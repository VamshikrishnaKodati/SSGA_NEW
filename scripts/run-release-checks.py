"""Run all isolated release suites; preserve a machine-readable outcome per suite."""
import json
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
RESULT = ROOT / '.integration.local/remaining-work/release-suites.json'


def main():
    results = []
    for label, flags in [('integration-acceptance', []), ('payroll-pdf', ['--payroll-only']), ('remaining-sixteen', ['--release'])]:
        started = time.monotonic()
        log = RESULT.parent / (label + '.log')
        with log.open('w', encoding='utf-8') as output:
            child = subprocess.run([sys.executable, str(ROOT / 'scripts/run-acceptance.py'), *flags],
                                   cwd=ROOT, stdout=output, stderr=subprocess.STDOUT, timeout=1800)
        results.append({'suite': label, 'exitCode': child.returncode,
                        'seconds': round(time.monotonic() - started, 2), 'log': str(log.relative_to(ROOT))})
        RESULT.write_text(json.dumps(results, indent=2), encoding='utf-8')
        print(label + ': ' + ('PASS' if child.returncode == 0 else 'FAILED (see result log)'), flush=True)
    return 1 if any(row['exitCode'] for row in results) else 0


if __name__ == '__main__':
    RESULT.parent.mkdir(parents=True, exist_ok=True)
    raise SystemExit(main())
