"""Bootstrap or clone a disposable schema; run synthetic checks as ssga_app; clean up."""
import os
import getpass
import sys
from pathlib import Path
import re
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / '.integration.local'
DB_PATTERN = r'ssga_it_[a-f0-9]{12}'
BOOTSTRAP_MANIFEST = ROOT / 'database/bootstrap-manifest.txt'


def disposable_name(name):
    if not re.fullmatch(DB_PATTERN, name):
        raise ValueError('Refusing to modify a database outside the integration namespace')
    return name


def bootstrap_files():
    lines = BOOTSTRAP_MANIFEST.read_text(encoding='utf-8').splitlines()
    return [line.strip() for line in lines if line.strip() and not line.lstrip().startswith('#')]


def main(serve=False, clean=False):
    source = os.environ.get('SSGA_TEST_SOURCE_DB', 'ssga_new_db')
    if not clean and re.fullmatch(DB_PATTERN, source):
        raise ValueError('Source must be the existing application schema, not a test database')
    admin_password = os.environ.get('PGPASSWORD') or getpass.getpass('Local PostgreSQL admin password: ')
    app_password = os.environ.get('SSGA_DB_PASSWORD') or getpass.getpass('ssga_app password: ')
    if not admin_password or not app_password:
        raise ValueError('Set PGPASSWORD (local PostgreSQL admin) and SSGA_DB_PASSWORD (ssga_app)')
    pg_dir = Path(os.environ.get('PG_BIN', r'C:/Program Files/PostgreSQL/18/bin'))
    psql = str(pg_dir / ('psql.exe' if os.name == 'nt' else 'psql'))
    dump = str(pg_dir / ('pg_dump.exe' if os.name == 'nt' else 'pg_dump'))
    if not Path(psql).is_file() or not Path(dump).is_file():
        raise ValueError('Set PG_BIN to a directory containing psql and pg_dump')
    for port in (18081, 18731):
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))
    WORK.mkdir(exist_ok=True)
    name = disposable_name('ssga_it_' + uuid.uuid4().hex[:12])
    env = dict(os.environ, PGPASSWORD=admin_password, PGHOST='127.0.0.1', PGPORT='5432',
               PGUSER='postgres', PGCLIENTENCODING='UTF8')
    runtime_env = {key: value for key, value in env.items()
                   if key not in ('PGPASSWORD', 'SSGA_DB_PASSWORD')}
    children = []
    logs = []
    created = False

    def sql(database, *, query=None, file=None):
        args = [psql, '-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-d', database]
        result = subprocess.run(args, input=query if file is None else file.read_text(encoding='utf-8-sig'),
                                env=env, capture_output=True, text=True, encoding='utf-8', timeout=60)
        if result.returncode:
            message = result.stderr.replace(admin_password, '[redacted]').replace(app_password, '[redacted]')
            raise RuntimeError(message[-3500:])
        return result.stdout.strip()

    def start(command, cwd, settings, label):
        log = (WORK / (label + '.log')).open('w', encoding='utf-8')
        logs.append(log)
        child = subprocess.Popen(command, cwd=cwd, env=dict(runtime_env, **settings), stdout=log,
                                 stderr=subprocess.STDOUT,
                                 creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
        children.append(child)
        return child

    def ready(url, child):
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise RuntimeError('Local server exited; see .integration.local logs')
            try:
                with urllib.request.urlopen(url, timeout=2) as response:
                    if response.status == 200:
                        return
            except (urllib.error.URLError, TimeoutError):
                pass
            time.sleep(0.5)
        raise RuntimeError('Local server did not become ready within 60 seconds')

    try:
        flags = sql('postgres', query="SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='ssga_app';")
        if flags != 'f':
            raise RuntimeError('ssga_app must exist and must not bypass row-level security')
        sql('postgres', query='CREATE DATABASE ' + name)
        created = True
        if clean:
            for relative in bootstrap_files():
                sql(name, file=ROOT / 'database' / relative)
            # Synthetic fixtures use fixed ids; the bootstrap's reference rows make room.
            sql(name, file=ROOT / 'database/integration/reset-reference-data.sql')
            print('Clean bootstrap ready:', name, flush=True)
        else:
            schema = WORK / 'schema.sql'
            subprocess.run([dump, '-w', '--schema-only', '--file', str(schema), '--dbname', source],
                           env=env, check=True, timeout=60)
            sql(name, file=schema)
            if sql(name, query="SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='import_jobs' AND column_name='upload_scope_type'") == '0':
                sql(name, file=ROOT / 'database/55_import_scope_snapshot.sql')
            sql(name, file=ROOT / 'database/56_import_contract_versions.sql')
            sql(name, file=ROOT / 'database/57_import_rejection_visibility.sql')
            sql(name, file=ROOT / 'database/58_import_temp_hrms_allocator.sql')
            # ACLs, function owners, FORCE RLS and application role are copied unchanged.
            print('Schema clone ready:', name, flush=True)
        sql(name, file=ROOT / 'database/integration/fixtures.sql')
        build = subprocess.run([str(ROOT / 'backend/mvnw.cmd') if os.name == 'nt' else './mvnw',
                                '-q', '-DskipTests', 'package'], cwd=ROOT / 'backend', env=runtime_env)
        if build.returncode:
            raise RuntimeError('Backend packaging failed')
        backend = start(['java', '-jar', str(ROOT / 'backend/target/ssga-backend-0.0.1-SNAPSHOT.jar')],
                        ROOT / 'backend', {
                            'SPRING_DATASOURCE_URL': 'jdbc:postgresql://127.0.0.1:5432/' + name,
                            'SPRING_DATASOURCE_USERNAME': 'ssga_app',
                            'SPRING_DATASOURCE_PASSWORD': app_password,
                            'SERVER_PORT': '18081', 'SERVER_ADDRESS': '127.0.0.1',
                            'LOGGING_LEVEL_ORG_SPRINGFRAMEWORK_SECURITY': 'INFO',
                            'LOGGING_LEVEL_ORG_SPRINGFRAMEWORK_WEB': 'INFO',
                            'SSGA_IMPORT_STORAGE_DIR': str(WORK / name / 'imports'),
                            'SSGA_STATEMENT_STORAGE_DIR': str(WORK / name / 'statements'),
                        }, 'backend')
        ready('http://127.0.0.1:18081/api/health', backend)
        frontend = start(['node', 'node_modules/vite/bin/vite.js', '--host', '127.0.0.1',
                          '--port', '18731', '--strictPort'], ROOT / 'Frontend',
                         {'SSGA_API_TARGET': 'http://127.0.0.1:18081'}, 'frontend')
        ready('http://127.0.0.1:18731', frontend)
        result = subprocess.run([shutil.which('npx.cmd' if os.name == 'nt' else 'npx'), '--no-install',
                                 'playwright', 'test', '--config', 'playwright.integration.config.js'],
                                cwd=ROOT / 'Frontend', env=dict(runtime_env, SSGA_INTEGRATION_DB=name), timeout=360)
        if result.returncode:
            raise RuntimeError('Integration browser checks failed; see .integration.local/browser-results')
        sql(name, file=ROOT / 'database/integration/assert-audit.sql')
        scope_check = subprocess.run([psql, '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-d', name],
                                    input=(ROOT / 'database/integration/assert-scope.sql').read_text(),
                                    env=dict(env, PGUSER='ssga_app', PGPASSWORD=app_password),
                                    capture_output=True, text=True, timeout=30)
        if scope_check.returncode:
            raise RuntimeError(scope_check.stderr.replace(app_password, '[redacted]')[-3500:])
        print('Integration UI, audit, child-scope and identity-cleanup checks passed as ssga_app.', flush=True)
        if serve:
            print('Synthetic review: http://127.0.0.1:18731 (backend 18081). Ctrl+C stops servers and removes ' + name, flush=True)
            while True:
                time.sleep(30)
    finally:
        for child in reversed(children):
            child.terminate()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=10)
        for log in logs:
            log.close()
        if created:
            disposable_name(name)
            sql('postgres', query='DROP DATABASE ' + name)
            print('Removed disposable database:', name, flush=True)


if __name__ == '__main__':
    flags = sys.argv[1:]
    if set(flags) - {'--serve', '--clean'} or len(flags) != len(set(flags)):
        raise SystemExit('Usage: python scripts/run-integration.py [--serve] [--clean]')
    try:
        main(serve='--serve' in flags, clean='--clean' in flags)
    except KeyboardInterrupt:
        print('Stopped synthetic review.')
