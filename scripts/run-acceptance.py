"""Run integration, acceptance and salary-import tests on a fresh synthetic database."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / '.integration.local'
WORK.mkdir(exist_ok=True)
spec = importlib.util.spec_from_file_location('integration', ROOT / 'scripts/run-integration.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
name = runner.disposable_name('ssga_it_' + uuid.uuid4().hex[:12])
psql = r'C:/Program Files/PostgreSQL/18/bin/psql.exe'
env = dict(os.environ, PGHOST='127.0.0.1', PGPORT='5432', PGUSER='postgres', PGCONNECT_TIMEOUT='5')
# Local PostgreSQL accepts these loopback connections without a password.
env.pop('PGPASSWORD', None)
children, logs = [], []
created = False
payroll_only = '--payroll-only' in sys.argv
release_only = '--release' in sys.argv
regression_only = '--regression' in sys.argv

def sql(db, query):
    result = subprocess.run([psql, '-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db],
                            input=query, text=True, encoding='utf-8', capture_output=True, env=env, timeout=60)
    if result.returncode:
        raise RuntimeError(result.stderr[-2500:])
    return result.stdout.strip()

def start(command, cwd, settings, label):
    log = (WORK / ('ssga-import-' + label + '.log')).open('w', encoding='utf-8')
    logs.append(log)
    child = subprocess.Popen(command, cwd=cwd, env=dict({k: v for k, v in env.items() if k not in ('PGPASSWORD', 'SSGA_DB_PASSWORD')}, **settings), stdout=log,
                             stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
    children.append(child)
    return child

def ready(url, child):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError('Server exited: see ssga-import logs')
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(.5)
    raise RuntimeError('Server readiness timed out')

# Each suite builds its own source copy; the user's running development JAR stays untouched.
build_root = WORK / name / 'backend'
build_root.mkdir(parents=True, exist_ok=True)
for directory in ('src', '.mvn'):
    shutil.copytree(ROOT / 'backend' / directory, build_root / directory)
for filename in ('pom.xml', 'mvnw.cmd'):
    shutil.copy2(ROOT / 'backend' / filename, build_root / filename)
shutil.copytree(ROOT / 'database', build_root.parent / 'database')

mapping_path = ROOT / 'Frontend/tests/fixtures/salary-mapping.json'
mapping = json.loads(mapping_path.read_text())
workbook = ROOT / 'Frontend/tests/fixtures/e2e_payroll_approval.xlsx'
ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(workbook) as z:
    shared = [''.join(si.itertext()) for si in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('s:si', ns)] if 'xl/sharedStrings.xml' in z.namelist() else []
    rows = []
    for row in ET.fromstring(z.read('xl/worksheets/sheet1.xml')).findall('.//s:row', ns):
        values = []
        for cell in row.findall('s:c', ns):
            value = cell.find('s:v', ns)
            inline = cell.find('s:is', ns)
            value = value.text if value is not None else ''.join(inline.itertext()) if inline is not None else ''
            values.append(shared[int(value)] if cell.get('t') == 's' else value)
        rows.append(values)
headers, *data = rows
components = mapping['columnMapping']['componentColumns']
assert all(header in headers for header in components.values())
expected = sum(row[headers.index(header)] != '' for row in data for header in components.values())
assert expected == 10 and [row[0] for row in data] == ['1001', '1002']
password = re.search(r"const PASSWORD = '([^']+)'", (ROOT / 'Frontend/integration/workflow.spec.js').read_text()).group(1)

try:
    for port in (18081, 18731):
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))
    subprocess.run([str(build_root / 'mvnw.cmd'), '-o', '-q', *(['-DskipTests'] if payroll_only or release_only or regression_only else []), 'package'],
                   cwd=build_root, check=True, timeout=180)
    assert sql('postgres', "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='ssga_app'") == 'f'
    sql('postgres', 'CREATE DATABASE ' + name)
    created = True
    for relative in runner.bootstrap_files():
        sql(name, (ROOT / 'database' / relative).read_text(encoding='utf-8-sig'))
    sql(name, (ROOT / 'database/integration/reset-reference-data.sql').read_text())
    sql(name, (ROOT / 'database/integration/fixtures.sql').read_text())
    if payroll_only:
        sql(name, (ROOT / 'database/integration/payroll-proof.sql').read_text())
    salary_fixture = """BEGIN;
      INSERT INTO employees(employee_code,hrms_id,division_id,name,date_of_joining)
      VALUES ('SALARY-1','1001',1,'Synthetic Salary Employee 1','2020-01-01'),
             ('SALARY-2','1002',1,'Synthetic Salary Employee 2','2020-01-01');
      INSERT INTO salary_components(component_code,component_name,category,calculation_type,display_order)
      VALUES ('HRA','Synthetic HRA','EARNING','FIXED',4),
             ('DA','Synthetic DA','EARNING','FIXED',5),
             ('PF','Synthetic PF','DEDUCTION','FIXED',6),
             ('TDS','Synthetic TDS','DEDUCTION','FIXED',7)
      ON CONFLICT (component_code) DO NOTHING;
      COMMIT;"""
    assert sql(name, 'SELECT count(*) FROM import_jobs') == '0'
    print('Fresh synthetic database:', name, '; payroll proof' if payroll_only else '; expected salary records: ' + str(expected), flush=True)
    backend_command = ['java', '-jar', str(build_root / 'target/ssga-backend-0.0.1-SNAPSHOT.jar')]
    backend_settings = {
        'SPRING_DATASOURCE_URL': 'jdbc:postgresql://127.0.0.1:5432/' + name + '?ApplicationName=' + name,
        'SPRING_DATASOURCE_USERNAME': 'ssga_app', 'SPRING_DATASOURCE_PASSWORD': os.environ.get('SSGA_DB_PASSWORD', ''),
        'SSGA_DB_PASSWORD': os.environ.get('SSGA_DB_PASSWORD', ''), 'SERVER_PORT': '18081', 'SERVER_ADDRESS': '127.0.0.1',
        'LOGGING_LEVEL_ORG_SPRINGFRAMEWORK_SECURITY': 'INFO',
        'LOGGING_LEVEL_ROOT': 'INFO', 'LOGGING_LEVEL_ORG_SPRINGFRAMEWORK_JDBC_CORE': 'INFO', 'LOGGING_LEVEL_ORG_SPRINGFRAMEWORK_WEB': 'INFO',
        'SSGA_IMPORT_STORAGE_DIR': str(WORK / name / 'imports'),
        'SSGA_STATEMENT_STORAGE_DIR': str(WORK / name / 'statements'),
    }
    backend = start(backend_command, build_root, backend_settings, 'backend')
    ready('http://127.0.0.1:18081/api/health', backend)
    # Check live JDBC sessions, not just the intended datasource environment.
    identity = sql('postgres', "SELECT DISTINCT datname || '|' || usename || '|' || host(client_addr) FROM pg_stat_activity WHERE application_name='" + name + "'")
    assert identity == name + '|ssga_app|127.0.0.1', identity
    assert sql(name, 'SELECT current_database()') == name
    print('Verified live backend sessions and psql use the same loopback disposable database.', flush=True)
    frontend = start(['node', 'node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '18731', '--strictPort'], ROOT / 'Frontend',
                     {'SSGA_API_TARGET': 'http://127.0.0.1:18081'}, 'frontend')
    ready('http://127.0.0.1:18731', frontend)
    control = WORK / name / 'control'
    control.mkdir(parents=True)
    test_env = dict(env, SSGA_INTEGRATION_DB=name, SSGA_TEST_CONTROL_DIR=str(control),
        SSGA_TEST_BASE_URL='http://127.0.0.1:18731',
        SSGA_TEST_WORKBOOK=str(workbook), SSGA_TEST_MAPPING=str(mapping_path),
        SSGA_TEST_SALARY_ROWS=str(expected), SSGA_TEST_DB_URL='postgresql://postgres@127.0.0.1:5432/' + name)
    test_env['PATH'] = str(Path(psql).parent) + os.pathsep + test_env['PATH']
    for role in ('MAKER', 'CHECKER', 'FINALIZER'):
        test_env['SSGA_' + role + '_USER'] = 'it_' + role.lower()
        test_env['SSGA_' + role + '_PASSWORD'] = password
    def browser_tests(args):
        global backend
        command = [shutil.which('npx.cmd'), '--no-install', 'playwright', 'test', *args, '--workers=1']
        child = subprocess.Popen(command, cwd=ROOT / 'Frontend', env=test_env)
        children.append(child)
        deadline = time.monotonic() + (1800 if release_only else 600)
        while child.poll() is None:
            if time.monotonic() > deadline:
                raise RuntimeError('Browser suite exceeded its bounded execution window')
            if (control / 'restart').exists():
                backend.kill()
                backend.wait(timeout=15)
                sql(name, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'BEGIN; LOCK TABLE employee_salary_values%'")
                backend = start(backend_command, build_root, backend_settings, 'backend-restarted')
                ready('http://127.0.0.1:18081/api/health', backend)
                assert sql('postgres', "SELECT count(*) FROM pg_stat_activity WHERE datname='" + name + "' AND application_name='" + name + "' AND usename='ssga_app'") != '0'
                (control / 'restart').unlink()
                (control / 'restarted').touch()
                print('Restarted only the isolated backend; disposable database identity reverified.', flush=True)
            time.sleep(.2)
        return child.returncode

    if regression_only:
        result = browser_tests(['--config', 'playwright.acceptance.config.js', 'zzz-self-service.spec.js', 'zzzz-generation-readiness.spec.js'])
        (WORK / 'remaining-work/focused-regression-result.json').write_text(json.dumps({
            'database': name, 'backendAndPsqlIdentityVerified': True, 'exitCode': result,
            'cases': ['self-service linked employee', 'two-employee readiness and approved correction'],
        }, indent=2))
        raise SystemExit(result)

    if release_only:
        test_env['SSGA_RELEASE_EVIDENCE_DIR'] = str(WORK / 'remaining-work' / 'release-evidence')
        Path(test_env['SSGA_RELEASE_EVIDENCE_DIR']).mkdir(parents=True, exist_ok=True)
        test_env['PLAYWRIGHT_JSON_OUTPUT_FILE'] = str(Path(test_env['SSGA_RELEASE_EVIDENCE_DIR']) / 'playwright-results.json')
        result = browser_tests(['--config', 'playwright.release.config.js', '--reporter=list,json'])
        (Path(test_env['SSGA_RELEASE_EVIDENCE_DIR']) / 'run-result.json').write_text(json.dumps({
            'database': name, 'backendAndPsqlIdentityVerified': True, 'exitCode': result,
            'command': 'python scripts/run-acceptance.py --release',
        }, indent=2))
        raise SystemExit(result)

    if payroll_only:
        test_env['SSGA_PAYROLL_EVIDENCE_DIR'] = str(WORK / name / 'payroll-proof')
        Path(test_env['SSGA_PAYROLL_EVIDENCE_DIR']).mkdir(parents=True, exist_ok=True)
        test_env['PLAYWRIGHT_JSON_OUTPUT_FILE'] = str(WORK / name / 'payroll-proof/playwright-results.json')
        print('Payroll evidence:', test_env['SSGA_PAYROLL_EVIDENCE_DIR'], flush=True)
        result = browser_tests(['--config', 'playwright.acceptance.config.js', 'payroll-proof.spec.js', '--reporter=list,json'])
        (WORK / name / 'payroll-proof/run-result.json').write_text(json.dumps({
            'database': name, 'backendAndPsqlIdentityVerified': True,
            'exitCode': result, 'command': 'python scripts/run-acceptance.py --payroll-only',
        }, indent=2))
        raise SystemExit(result)

    failures = browser_tests(['--config', 'playwright.integration.config.js', 'workflow.spec.js', 'security.spec.js'])
    if not failures:
        sql(name, (ROOT / 'database/integration/assert-audit.sql').read_text())
        failures |= browser_tests(['--config', 'playwright.acceptance.config.js'])
    sql(name, salary_fixture)
    failures |= browser_tests(['ssga-import.spec.cjs'])
    scope = subprocess.run([psql, '-X', '-w', '-v', 'ON_ERROR_STOP=1', '-d', name],
                           input=(ROOT / 'database/integration/assert-scope.sql').read_text(),
                           env=dict(env, PGUSER='ssga_app', PGPASSWORD=os.environ.get('SSGA_DB_PASSWORD', '')), capture_output=True, text=True, timeout=30)
    if scope.returncode:
        raise RuntimeError(scope.stderr)
    print('Verified cross-division denial and transaction-local identity cleanup as ssga_app.', flush=True)
    print('Persisted import result:', sql(name, "SELECT status || '|' || (SELECT count(*) FROM employee_salary_values v WHERE v.import_job_id=j.id) FROM import_jobs j ORDER BY id DESC LIMIT 1"), flush=True)
    raise SystemExit(failures)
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
        runner.disposable_name(name)
        sql('postgres', 'DROP DATABASE ' + name)
        print('Removed disposable database:', name, flush=True)
