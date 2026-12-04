import unittest
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location('run_integration', Path(__file__).with_name('run-integration.py'))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
disposable_name = runner.disposable_name


class DatabaseGuardTest(unittest.TestCase):
    def test_accepts_generated_namespace(self):
        self.assertEqual(disposable_name('ssga_it_012345abcdef'), 'ssga_it_012345abcdef')

    def test_refuses_shared_database_and_sql_metacharacters(self):
        for value in ('postgres', 'ssga_new_db', 'ssga_it_', 'ssga_it_012345abcdef; DROP DATABASE postgres',
                      'ssga_it_012345abcdef\n', 'ssga_it_012345abcdeg'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                disposable_name(value)


class BootstrapManifestTest(unittest.TestCase):
    def test_entries_are_unique_existing_basename_files(self):
        names = runner.bootstrap_files()
        self.assertEqual(names[:2], ['00_roles.sql', '01_schema.sql'])
        self.assertEqual(len(names), len(set(names)))
        for name in names:
            with self.subTest(name=name):
                self.assertRegex(name, r'^[0-9A-Za-z_.-]+\.sql$')
                self.assertTrue((runner.BOOTSTRAP_MANIFEST.parent / name).is_file())

    def test_excludes_baseline_and_demo_or_unapplied_files(self):
        names = set(runner.bootstrap_files())
        for name in ('19_clean_slate_and_demo_setup.sql', '35_srs_demo_division25.sql',
                     '44_bind_division_scopes.sql', '46_bind_remaining_scopes.sql',
                     'seed_demo_users.sql', 'seed_bootstrap_admin.sql'):
            self.assertNotIn(name, names)
        for number in range(2, 15):
            prefix = f'{number:02d}_'
            self.assertFalse(any(n.startswith(prefix) for n in names), prefix)

    def test_scope_contract_migrations_come_last(self):
        self.assertIn('32_add_password_reset_tokens.sql', runner.bootstrap_files())
        self.assertEqual(runner.bootstrap_files()[-6:],
                         ['55_import_scope_snapshot.sql', '56_import_contract_versions.sql',
                          '57_import_rejection_visibility.sql', '58_import_temp_hrms_allocator.sql',
                          '59_payroll_review_version_and_sources.sql', '60_audit_request_context.sql'])


if __name__ == '__main__':
    unittest.main()
