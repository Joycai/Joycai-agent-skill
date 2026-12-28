import base64
import json
from pathlib import Path
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
import dashboard  # noqa: E402

PNG = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII='
)
PNG2 = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
)


class RepairTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for folder in ['references', 'inputs', 'tasks', 'retained', '.studio']:
            (self.root / folder).mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        self.tmp.cleanup()

    def write_json(self, rel, data):
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        return p

    def test_discovers_legacy_task_and_keeps_dry_run_clean(self):
        (self.root / 'generations/old-batch/out.png').parent.mkdir(parents=True, exist_ok=True)
        (self.root / 'generations/old-batch/out.png').write_bytes(PNG)
        self.write_json('generations/old-batch/task.json', {
            'id': 'legacy-01',
            'title': 'Legacy Batch',
            'kind': 'generation',
            'status': 'completed',
            'steps': [{
                'id': 's1',
                'version': 'V1',
                'status': 'completed',
                'outputs': [{'id': 'O001', 'path': 'generations/old-batch/out.png'}],
            }],
        })
        proj_path = self.write_json('.studio/project.json', {
            'schema_version': 1,
            'title': 'Legacy',
            'references': [],
            'tasks': [],
            'retained': [{
                'id': 'R1',
                'title': 'Retained',
                'path': 'generations/old-batch/out.png',
                'scope': 'main',
                'status': 'retained',
                'confirmation': 'ok',
                'origin': {'task': 'legacy-01', 'step': 's1', 'output': 'O001'},
            }],
            'scan_roots': ['references', 'inputs', 'tasks', 'retained'],
        })
        before = proj_path.read_text(encoding='utf-8')

        report = dashboard.repair(self.root, apply=False)
        self.assertFalse(report['valid'])
        self.assertTrue(report['can_apply'])
        self.assertFalse(report['applied'])
        self.assertEqual(proj_path.read_text(encoding='utf-8'), before)
        self.assertTrue(any(a['code'] == 'register_discovered_tasks' for a in report['actions']))

        applied = dashboard.repair(self.root, apply=True)
        self.assertTrue(applied['applied'])
        self.assertTrue(applied['valid'])
        self.assertTrue(applied['backups'])
        self.assertTrue((self.root / applied['backups'][0]).is_file())
        dashboard.read_project(self.root)

    def test_dangling_reference_and_retained_origins(self):
        (self.root / 'references/ref-a.png').write_bytes(PNG)
        (self.root / 'references/ref-b.png').write_bytes(PNG2)
        (self.root / 'tasks/t1/out.png').parent.mkdir(parents=True, exist_ok=True)
        (self.root / 'tasks/t1/out.png').write_bytes(PNG)
        (self.root / 'retained/copy.png').write_bytes(PNG2)

        self.write_json('tasks/t1/task.json', {
            'id': 't1',
            'title': 'Task 1',
            'kind': 'generation',
            'status': 'completed',
            'steps': [{
                'id': 's1',
                'version': 'V1',
                'status': 'completed',
                'outputs': [{'id': 'O1', 'path': 'tasks/t1/out.png'}],
            }],
        })
        self.write_json('.studio/project.json', {
            'schema_version': 1,
            'title': 'Mixed',
            'tasks': [],
            'references': [
                {
                    'id': 'ref-matched',
                    'title': 'Matched Ref',
                    'path': 'tasks/t1/out.png',
                    'scope': 'main',
                    'source': 'gen',
                    'status': 'provisional',
                    'origin': {'task': 'missing', 'step': 'x', 'output': 'O9'},
                },
                {
                    'id': 'ref-unmatched',
                    'title': 'Unmatched Ref',
                    'path': 'references/ref-b.png',
                    'scope': 'main',
                    'source': 'manual',
                    'status': 'provisional',
                    'origin': {'task': 'gone', 'step': 's0', 'output': 'O0'},
                },
            ],
            'retained': [
                {
                    'id': 'ret-match-sha',
                    'title': 'Matched by SHA',
                    'path': 'references/ref-a.png',
                    'scope': 'main',
                    'status': 'retained',
                    'confirmation': 'ok',
                    'origin': {'task': 'bad', 'step': 's0', 'output': 'O0'},
                },
                {
                    'id': 'ret-missing-task',
                    'title': 'Missing Task',
                    'path': 'retained/copy.png',
                    'scope': 'main',
                    'status': 'retained',
                    'confirmation': 'ok',
                    'origin': {'task': '2026-11-29-sect-uniform-sheet', 'step': 'formal-mcp-01', 'output': 'O001'},
                },
                {
                    'id': 'ret-missing-step',
                    'title': 'Missing Step',
                    'path': 'retained/copy.png',
                    'scope': 'main',
                    'status': 'retained',
                    'confirmation': 'ok',
                    'origin': {'task': 't1', 'step': 'formal-02', 'output': 'O002'},
                },
            ],
            'archives': [
                {'path': 'references/ref-a.png', 'reason': 'old', 'archived': True},
                {'path': 'references/ref-a.png', 'reason': 'updated', 'archived': True},
            ],
        })

        report = dashboard.repair(self.root, apply=False)
        self.assertTrue(report['can_apply'])
        codes = {a['code'] for a in report['actions']}
        self.assertIn('fill_default', codes)
        self.assertIn('dedupe_archives', codes)
        self.assertIn('fix_origin', codes)
        self.assertIn('remove_reference_origin', codes)
        self.assertIn('recover_retained_origin', codes)

        applied = dashboard.repair(self.root, apply=True)
        self.assertTrue(applied['applied'])
        project, tasks = dashboard.read_project(self.root)
        refs = {r['id']: r for r in project['references']}
        self.assertEqual(refs['ref-matched']['origin'], {'task': 't1', 'step': 's1', 'output': 'O1'})
        self.assertNotIn('origin', refs['ref-unmatched'])
        rets = {r['id']: r for r in project['retained']}
        self.assertEqual(rets['ret-match-sha']['origin'], {'task': 't1', 'step': 's1', 'output': 'O1'})
        self.assertEqual(len(project['archives']), 1)
        self.assertEqual(project['archives'][0]['reason'], 'updated')
        task_ids = {t['id'] for t in tasks}
        self.assertIn('2026-11-29-sect-uniform-sheet', task_ids)

    def test_corrupt_json_is_unfixable(self):
        proj = self.root / '.studio/project.json'
        proj.write_text('{not json', encoding='utf-8')
        report = dashboard.repair(self.root, apply=False)
        self.assertFalse(report['valid'])
        self.assertFalse(report['can_apply'])
        self.assertTrue(report['unfixable'])
        with self.assertRaises(ValueError):
            dashboard.repair(self.root, apply=True)


if __name__ == '__main__':
    unittest.main()
