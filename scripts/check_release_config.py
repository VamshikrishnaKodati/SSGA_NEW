"""Read-only configuration checks; does not contact or certify a deployment."""
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


def findings(frontend, production, application):
    headers = {item['key'].lower(): item['value'] for rule in frontend.get('headers', [])
               if rule.get('source') == '/(.*)' for item in rule.get('headers', [])}
    checks = {
        'frontend_nosniff': headers.get('x-content-type-options') == 'nosniff',
        'frontend_frame_restriction': headers.get('x-frame-options') == 'DENY',
        'frontend_csp': "frame-ancestors 'none'" in headers.get('content-security-policy', ''),
        'secure_production_cookie': 'secure: true' in production and 'http-only: true' in production,
        'production_reset_token_not_exposed': 'dev-mode: false' in production,
        'production_timeout_requires_owner_value': 'timeout: ${SSGA_SESSION_TIMEOUT}' in production,
        'no_security_debug_logging': 'org.springframework.security: DEBUG' not in application,
        'no_default_database_password': 'password: ${SSGA_DB_PASSWORD}' in application,
    }
    return checks


class ConfigCheckTest(unittest.TestCase):
    def test_missing_settings_fail(self):
        self.assertFalse(all(findings({}, '', '').values()))

    def test_repository_settings(self):
        checks = read_checks()
        self.assertTrue(all(checks.values()), checks)


def read_checks():
    backend = ROOT / 'backend/src/main/resources'
    return findings(json.loads((ROOT / 'vercel.json').read_text()),
                    (backend / 'application-production.yml').read_text(),
                    (backend / 'application.yml').read_text())


if __name__ == '__main__':
    checks = read_checks()
    result = {'sourceChecks': checks, 'deployedTLSCookiesEncryptionVerified': False,
              'limits': 'Source configuration only. No remote deployment, certificate, disk/database encryption or backup verification.'}
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if all(checks.values()) else 1)
