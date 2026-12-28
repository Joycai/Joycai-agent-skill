"""Run: python3 -m unittest discover -s <this directory> -v"""
import base64
import contextlib
from hashlib import sha256
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

SPEC = importlib.util.spec_from_file_location('dashboard', Path(__file__).resolve().parents[1] / 'dashboard.py')
dashboard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dashboard)
# Valid 1x1 PNG, no image dependencies.
PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082')


class DashboardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.quiet = contextlib.redirect_stdout(io.StringIO())
        self.quiet.__enter__()
        self.no_sips = patch.object(dashboard.shutil, 'which', return_value=None)
        self.no_sips.start()
        dashboard.init(self.root)

    def tearDown(self):
        self.no_sips.stop()
        self.quiet.__exit__(None, None, None)
        self.temp.cleanup()

    def task(self):
        d = self.root / 'tasks/t1'
        d.mkdir(exist_ok=True)
        (d / 'output #1.png').write_bytes(PNG)
        (d / 'prompt.txt').write_text('</script><script>alert("x")</script>\n真实 prompt', encoding='utf-8')
        task = {'id': 't1', 'title': '任务一', 'kind': 'generate', 'status': 'completed', 'steps': [
            {'id': 's1', 'version': 'V1', 'status': 'failed', 'model': 'A', 'inputs': [], 'outputs': [], 'error': 'tool failed'},
            {'id': 's2', 'version': 'V2', 'status': 'completed', 'model': 'B', 'parameters': {'size': '2K'},
             'prompt': {'path': 'tasks/t1/prompt.txt'},
             'inputs': [{'path': 'references/missing.png', 'role': '服装参考', 'sent': None}],
             'outputs': [{'id': 'o1', 'path': 'tasks/t1/output #1.png'}]}]}
        dashboard.dump(d / 'task.json', task)
        return task

    def test_initialization_preserves_existing_registry_and_sources(self):
        path = self.root / '.studio/project.json'
        p = dashboard.load(path)
        p['title'] = '保留标题'
        dashboard.dump(path, p)
        before = path.read_bytes()
        (self.root / 'references/untouched.png').write_bytes(PNG)
        dashboard.init(self.root, '不能覆盖')
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual((self.root / 'references/untouched.png').read_bytes(), PNG)
        self.assertTrue((self.root / 'dashboard/index.html').exists())

    def test_project_wide_scan_excludes_training_samples(self):
        samples = self.root / 'training/character/images'
        samples.mkdir(parents=True)
        (samples / 'private-sample.png').write_bytes(PNG)
        (self.root / 'ordinary.png').write_bytes(PNG)
        registry = self.root / '.studio/project.json'
        project = dashboard.load(registry)
        project['scan_roots'] = ['.', 'training/character']
        dashboard.dump(registry, project)
        data = dashboard.build(self.root)
        self.assertEqual([item['path'] for item in data['unregistered']], ['ordinary.png'])
        self.assertNotIn('private-sample.png', (self.root / 'dashboard/index.html').read_text(encoding='utf-8'))

    def test_workspace_initializer_keeps_custom_rules_and_index(self):
        import runpy
        initializer = Path(__file__).resolve().parents[3] / 'reference-image-workspace/scripts/init_workspace.py'
        (self.root / 'AGENTS.md').write_text('Custom project rules', encoding='utf-8')
        (self.root / 'references/INDEX.md').write_text('Existing index', encoding='utf-8')
        initialize = runpy.run_path(str(initializer))['initialize']
        initialize(self.root)
        initialize(self.root)
        self.assertEqual((self.root / 'AGENTS.md').read_text(), 'Custom project rules')
        self.assertEqual((self.root / 'references/INDEX.md').read_text(), 'Existing index')
        self.assertTrue((self.root / 'REFERENCE_WORKSPACE.md').exists())
        self.assertTrue((self.root / 'dashboard/index.html').exists())

    def test_attempt_provenance_missing_files_and_prompt_escaping(self):
        self.task()
        data = dashboard.build(self.root)
        steps = data['tasks'][0]['steps']
        self.assertEqual(steps[0]['status'], 'failed')
        self.assertEqual(steps[0]['outputs'], [])
        self.assertEqual(steps[1]['model'], 'B')
        self.assertIsNone(steps[1]['inputs'][0]['sent'])
        self.assertEqual(steps[1]['outputs'][0]['asset']['dimensions'], [1, 1])
        self.assertIn('%23', steps[1]['outputs'][0]['asset']['url'])
        self.assertEqual(data['warnings'], ['Missing file: references/missing.png'])
        html = (self.root / 'dashboard/index.html').read_text()
        self.assertNotIn('</script><script>alert', html)
        self.assertIn('\\u003c/script', html)
        self.assertEqual((self.root / 'tasks/t1/output #1.png').read_bytes(), PNG)

    def test_deleted_output_keeps_history_without_missing_warning(self):
        self.task()
        name = 'tasks/t1/output #1.png'
        (self.root / name).unlink()
        project, _ = dashboard.read_project(self.root)
        project['archives'] = [{'path': name, 'archived': True, 'deleted': True,
            'deleted_at': '2026-10-15T07:00:00+00:00', 'reason': 'User requested permanent deletion',
            'history': [{'action': 'permanent-delete'}]}]
        dashboard.dump(self.root / '.studio/project.json', project)
        data = dashboard.build(self.root)
        asset = data['tasks'][0]['steps'][1]['outputs'][0]['asset']
        self.assertTrue(asset['deleted'])
        self.assertFalse(asset['exists'])
        self.assertEqual(asset['deletion_reason'], 'User requested permanent deletion')
        self.assertEqual(data['warnings'], ['Missing file: references/missing.png'])
        self.assertEqual(data['tasks'][0]['steps'][1]['outputs'][0]['id'], 'o1')
        self.assertIn('真实 prompt', data['tasks'][0]['steps'][1]['prompt']['text'])
        # A reappearing file is not silently treated as a successful deletion.
        (self.root / name).write_bytes(PNG)
        self.assertIn('Marked deleted but file exists: ' + name, dashboard.build(self.root)['warnings'])

    def test_unsupported_deletion_marker_does_not_hide_missing_file(self):
        self.task()
        name = 'tasks/t1/output #1.png'
        (self.root / name).unlink()
        task = dashboard.load(self.root / 'tasks/t1/task.json')
        task['steps'][1]['outputs'][0]['deleted'] = True
        dashboard.dump(self.root / 'tasks/t1/task.json', task)
        self.assertIn('Missing file: ' + name, dashboard.build(self.root)['warnings'])
        project, _ = dashboard.read_project(self.root)
        project['archives'] = [{'path': name, 'archived': True, 'deleted': True,
                               'deleted_at': 'today', 'reason': 'x', 'history': []}]
        dashboard.dump(self.root / '.studio/project.json', project)
        with self.assertRaisesRegex(ValueError, 'permanent-delete history'):
            dashboard.build(self.root)

    def test_category_file_survives_rebuild_and_rejects_invalid_assignments(self):
        file = self.root / '.studio/categories.json'
        file.unlink()
        self.assertIn('校服', dashboard.build(self.root)['categories']['groups'])
        name = 'references/新素材.png'
        (self.root / name).write_bytes(PNG)
        data = {'version': 1, 'groups': {'礼服': ['照片']}, 'assignments': {name: ['礼服', '照片']}}
        dashboard.dump(file, data)
        self.assertEqual(dashboard.init(self.root)['categories'], data)
        self.assertEqual(dashboard.load(file), data)
        snapshot = self.root / 'dashboard/index.html'
        before = snapshot.read_bytes()
        data['assignments'][name][1] = '未知分类'
        dashboard.dump(file, data)
        with self.assertRaisesRegex(ValueError, 'Invalid category assignment'):
            dashboard.build(self.root)
        self.assertEqual(snapshot.read_bytes(), before)

    def test_new_images_are_not_silently_confirmed(self):
        (self.root / 'references/new.png').write_bytes(PNG)
        data = dashboard.build(self.root)
        self.assertEqual(data['references'], [])
        self.assertEqual(len(data['unregistered']), 1)

    def test_markdown_library_links_and_discovers_reference_documents(self):
        reference_dir = self.root / 'references'
        (reference_dir / '角色.md').write_text('# 角色\n正文检索词', encoding='utf-8')
        (reference_dir / '服装.MD').write_text('# 服装', encoding='utf-8')
        (reference_dir / '未登记.md').write_text('# 未登记', encoding='utf-8')
        self.task()
        (self.root / 'tasks/t1/NOTES.md').write_text('# 任务过程', encoding='utf-8')
        project, _ = dashboard.read_project(self.root)
        project['references'] = [{
            'id': 'character', 'title': '角色设定', 'path': 'references/角色.md',
            'category': '角色设定', 'scope': '角色外貌', 'status': 'confirmed',
            'source': '用户提供', 'confirmation': '用户确认',
            'documents': [
                {'path': 'references/角色.md'},
                {'title': '服装资料', 'path': 'references/服装.MD', 'category': '服装设定'},
            ],
        }]
        dashboard.dump(self.root / '.studio/project.json', project)

        documents = dashboard.build(self.root)['documents']
        self.assertEqual(len(documents), 3)
        by_path = {doc['path']: doc for doc in documents}
        self.assertEqual(by_path['references/角色.md']['category'], '角色设定')
        self.assertEqual(by_path['references/角色.md']['status'], 'confirmed')
        self.assertIn('正文检索词', by_path['references/角色.md']['text'])
        self.assertEqual(by_path['references/服装.MD']['category'], '服装设定')
        self.assertEqual(by_path['references/未登记.md']['status'], 'unregistered')

    def test_registration_is_idempotent_and_retains_lineage(self):
        self.task()
        (self.root / 'retained/keep.png').write_bytes(PNG)
        record = {'id': 'K1', 'title': '保留', 'path': 'retained/keep.png', 'scope': '作品',
                  'status': 'retained', 'confirmation': '用户说保留', 'origin': {'task': 't1', 'step': 's2', 'output': 'o1'}}
        dashboard.dump(self.root / '.studio/keep.json', record)
        for _ in range(2): dashboard.record(self.root, 'retained', '.studio/keep.json')
        project, _ = dashboard.read_project(self.root)
        self.assertEqual(len(project['retained']), 1)
        self.assertEqual(project['references'], [])
        (self.root / 'retained/keep.png').write_bytes(PNG + b'changed')
        with self.assertRaisesRegex(ValueError, 'differs'): dashboard.build(self.root)

    def test_bad_origin_and_duplicate_ids_fail(self):
        task = self.task()
        project, _ = dashboard.read_project(self.root)
        project['retained'] = [{'id':'K1','title':'x','path':'retained/x.png','scope':'作品','status':'retained',
                                'confirmation':'保留','origin':{'task':'t1','step':'s1','output':'missing'}}]
        with self.assertRaisesRegex(ValueError, 'Unknown origin'): dashboard.validate(project, [task])
        project['retained'] = []
        task['steps'].append(task['steps'][0])
        with self.assertRaisesRegex(ValueError, 'duplicate id'): dashboard.validate(project, [task])

    def test_paths_and_symlink_escape_rejected(self):
        for path in ['/etc/passwd', '../outside.png', 'https://example.com/image.png']:
            with self.assertRaises(ValueError): dashboard.local(self.root, path)
        (self.root / 'references/link').symlink_to(self.root.parent)
        with self.assertRaises(ValueError): dashboard.local(self.root, 'references/link/secret')

    def test_invalid_reference_does_not_replace_registry(self):
        path = self.root / '.studio/project.json'
        before = path.read_bytes()
        record = {'id':'R1','title':'x','path':'references/new.png','status':'confirmed','scope':'全身','source':'user'}
        dashboard.dump(self.root / '.studio/ref.json', record)
        with self.assertRaises(ValueError): dashboard.record(self.root, 'reference', '.studio/ref.json')
        self.assertEqual(path.read_bytes(), before)

    def test_import_artwork_multisource_and_initial_taxonomy(self):
        (self.root / 'inputs/a.png').write_bytes(PNG)
        (self.root / 'inputs/b.png').write_bytes(PNG)
        state = dashboard.sync(self.root)
        artwork = {
            'run': str(uuid.uuid4()),
            'engine': 'codex',
            'mode': 'edit',
            'prompt': 'combine two references',
            'png': base64.b64encode(PNG).decode('ascii'),
            'sha256': sha256(PNG).hexdigest(),
            'sources': ['inputs/a.png', 'inputs/b.png'],
            'category': '角色',
            'subcategory': '常服',
        }
        updated = dashboard.sync(self.root, expected_fingerprint=state['fingerprint'], artwork=artwork)
        rel_path = f"tasks/ai-{artwork['run']}/result.png"
        self.assertTrue((self.root / rel_path).is_file())
        task = dashboard.load(self.root / f"tasks/ai-{artwork['run']}/task.json")
        self.assertEqual(task['kind'], 'edit')
        self.assertEqual(
            task['steps'][0]['inputs'],
            [
                {'path': 'inputs/a.png', 'role': 'source', 'sent': True},
                {'path': 'inputs/b.png', 'role': 'reference', 'sent': True},
            ],
        )
        sample = next(s for s in updated['meta']['samples'] if s['path'] == rel_path)
        self.assertEqual(sample['category'], '角色')
        self.assertEqual(sample['subcategory'], '常服')
        self.assertEqual(updated['meta']['subcategories'], {'角色': ['常服']})

    def test_import_artwork_engine_identifier_validation(self):
        state = dashboard.sync(self.root)
        custom_run = str(uuid.uuid4())
        artwork = {
            'run': custom_run,
            'engine': 'custom-cli_1.0',
            'mode': 'generate',
            'prompt': 'custom engine art',
            'png': base64.b64encode(PNG).decode('ascii'),
            'sha256': sha256(PNG).hexdigest(),
        }
        dashboard.sync(self.root, expected_fingerprint=state['fingerprint'], artwork=artwork)
        self.assertTrue((self.root / f'tasks/ai-{custom_run}/result.png').is_file())
        fresh = dashboard.sync(self.root)
        for bad_engine in ('', '../evil', 'UPPER', 'bad engine', 'a' * 33, '-leading'):
            with self.assertRaises(ValueError):
                dashboard.sync(
                    self.root,
                    expected_fingerprint=fresh['fingerprint'],
                    artwork={**artwork, 'run': str(uuid.uuid4()), 'engine': bad_engine},
                )

    def test_import_file_and_validations(self):
        state = dashboard.sync(self.root)
        spec = {
            'directory': 'references',
            'filename': 'hero.png',
            'bytes': base64.b64encode(PNG).decode('ascii'),
            'sha256': sha256(PNG).hexdigest(),
            'title': '主角立绘',
            'category': '角色',
            'subcategory': '立绘',
            'decision': 'accepted',
            'note': 'imported',
        }
        updated = dashboard.sync(self.root, expected_fingerprint=state['fingerprint'], file_import=spec)
        self.assertTrue((self.root / 'references/hero.png').is_file())
        project, _ = dashboard.read_project(self.root)
        self.assertEqual(project['references'][0]['path'], 'references/hero.png')
        sample = next(s for s in updated['meta']['samples'] if s['path'] == 'references/hero.png')
        self.assertEqual(sample['title'], '主角立绘')
        self.assertEqual(sample['category'], '角色')
        self.assertEqual(sample['subcategory'], '立绘')
        self.assertEqual(sample['decision'], 'accepted')
        self.assertEqual(sample['note'], 'imported')

        # Collision rejected
        with self.assertRaises(dashboard.studio_meta.Conflict):
            dashboard.sync(self.root, expected_fingerprint=updated['fingerprint'], file_import=spec)
        # Traversal rejected
        with self.assertRaises(ValueError):
            dashboard.sync(self.root, expected_fingerprint=updated['fingerprint'],
                           file_import=dict(spec, filename='../escape.png'))
        # Invalid magic rejected
        bad_bytes = b'not-a-png'
        with self.assertRaises(ValueError):
            dashboard.sync(self.root, expected_fingerprint=updated['fingerprint'],
                           file_import=dict(spec, filename='bad.png',
                                            bytes=base64.b64encode(bad_bytes).decode('ascii'),
                                            sha256=sha256(bad_bytes).hexdigest()))

    def test_replace_file_backup_audit_and_stale_guard(self):
        target = self.root / 'references/old.png'
        target.write_bytes(PNG)
        new_png = PNG + b'\x00'
        old_sha = sha256(PNG).hexdigest()
        new_sha = sha256(new_png).hexdigest()
        state = dashboard.sync(self.root)

        # Stale target hash rejected
        with self.assertRaises(dashboard.studio_meta.Conflict):
            dashboard.sync(self.root, expected_fingerprint=state['fingerprint'], replacement={
                'path': 'references/old.png',
                'expected_target_sha256': '0' * 64,
                'bytes': base64.b64encode(new_png).decode('ascii'),
                'sha256': new_sha,
                'reason': 'replace stale check',
            })

        updated = dashboard.sync(self.root, expected_fingerprint=state['fingerprint'], replacement={
            'path': 'references/old.png',
            'expected_target_sha256': old_sha,
            'bytes': base64.b64encode(new_png).decode('ascii'),
            'sha256': new_sha,
            'reason': 'update illustration',
        })
        self.assertEqual(target.read_bytes(), new_png)
        sample = next(s for s in updated['meta']['samples'] if s['path'] == 'references/old.png')
        self.assertEqual(sample['content_sha256'], new_sha)
        self.assertNotIn('review_required', sample)

        audit = dashboard.load(self.root / '.studio/replace-audit.json')
        self.assertEqual(len(audit), 1)
        self.assertEqual(audit[0]['path'], 'references/old.png')
        self.assertEqual(audit[0]['old_sha256'], old_sha)
        self.assertEqual(audit[0]['new_sha256'], new_sha)
        self.assertEqual(audit[0]['reason'], 'update illustration')
        self.assertEqual((self.root / audit[0]['backup']).read_bytes(), PNG)


if __name__ == '__main__': unittest.main()
