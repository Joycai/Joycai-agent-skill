#!/usr/bin/env python3
"""Inspect dependencies, archive in place, or restore project image results."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import json
import dashboard


def normalized(root, path):
    return dashboard.local(root, path).relative_to(root).as_posix()


def inspect(root, paths):
    root = root.expanduser().resolve()
    project, tasks = dashboard.read_project(root)
    result = []
    for name in paths:
        name = normalized(root, name)
        target = dashboard.local(root, name)
        if target.suffix.lower() not in dashboard.IMAGE_TYPES or name.split('/')[0] in {'.studio', 'dashboard'}:
            raise ValueError('Only source/result images can be archived: ' + name)
        refs = []
        def visit(value, location):
            if isinstance(value, dict):
                if isinstance(value.get('path'), str) and normalized(root, value['path']) == name:
                    refs.append(location)
                for key, item in value.items():
                    if key != 'archives': visit(item, location + '/' + key)
            elif isinstance(value, list):
                for i, item in enumerate(value): visit(item, location + '/' + str(i))
        visit({k: v for k, v in project.items() if k != 'archives'}, 'project')
        for task in tasks: visit(task, 'task:' + task['id'])
        protected = [r for r in refs if r.startswith(('project/references/', 'project/retained/'))]
        # Textual mentions are advisory, not a complete semantic dependency graph.
        mentions = []
        roots = set(project.get('scan_roots', []) + ['references'])
        for folder in sorted(roots):
            directory = dashboard.local(root, folder)
            if not directory.is_dir(): continue
            for path in sorted(directory.rglob('*')):
                if path.suffix.lower() in {'.md', '.txt'} and path.is_file():
                    path = dashboard.local(root, path.relative_to(root).as_posix())
                    if name in path.read_text(encoding='utf-8', errors='replace'):
                        mentions.append(path.relative_to(root).as_posix())
        result.append({'path': name, 'exists': target.is_file(), 'references': refs,
                       'protected': protected, 'text_mentions': sorted(set(mentions))})
    return result


def update(root, paths, reason, restore=False, include_protected=False):
    root = root.expanduser().resolve()
    with dashboard.studio_meta.locked(root):
        return _update(root, paths, reason, restore, include_protected)


def _update(root, paths, reason, restore, include_protected):
    report = inspect(root, paths)
    project, _ = dashboard.read_project(root)
    if any(x.get('deleted') and x['path'] in {r['path'] for r in report} for x in project.get('archives', [])):
        raise ValueError('Permanently deleted result cannot be archived or restored; restore file bytes through a separate recovery workflow first')
    if any(not item['exists'] for item in report):
        raise ValueError('Missing target file; no archive state changed')
    if not restore and not include_protected and any(item['protected'] for item in report):
        raise ValueError('Target is a reference or retained result; preserve by default. Explicit user scope is required for --include-protected')
    project, _ = dashboard.read_project(root)
    entries = project.setdefault('archives', [])
    now = datetime.now(timezone.utc).isoformat()
    for item in report:
        entry = next((x for x in entries if x['path'] == item['path']), None)
        if entry is None:
            if restore: raise ValueError('Target has no archive record: ' + item['path'])
            entry = {'path': item['path'], 'history': []}
            entries.append(entry)
        entry.update(archived=not restore, reason=reason)
        entry['history'].append({'action': 'restore' if restore else 'archive', 'at': now,
                                 'reason': reason, 'references': item['references'],
                                 'text_mentions': item['text_mentions']})
    # Only the registry changes. Image bytes, task manifests and historical links stay intact.
    registry = dashboard.output_path(root, '.studio/project.json')
    before = registry.read_text(encoding='utf-8')
    dashboard.dump(registry, project)
    try:
        dashboard.build(root, _locked=True)
    except Exception:
        dashboard.atomic(registry, before)
        raise
    return report


def delete(root, paths, reason, include_protected=False, rebuild=True):
    root = root.expanduser().resolve()
    with dashboard.studio_meta.locked(root):
        return _delete(root, paths, reason, include_protected, rebuild)


def _delete(root, paths, reason, include_protected=False, rebuild=True):
    if not isinstance(reason, str) or not reason.strip():
        raise ValueError('Deletion requires a nonempty reason')
    reason = reason.strip()
    if not paths:
        raise ValueError('Deletion requires at least one path')
    seen_raw = set()
    seen_norm = set()
    for p in paths:
        if p in seen_raw:
            raise ValueError('Duplicate target path: ' + str(p))
        seen_raw.add(p)
        norm = normalized(root, p)
        if norm in seen_norm:
            raise ValueError('Duplicate target path: ' + norm)
        seen_norm.add(norm)
    report = inspect(root, paths)
    project, _ = dashboard.read_project(root)
    if any(not item['exists'] for item in report):
        missing = ', '.join(item['path'] for item in report if not item['exists'])
        raise ValueError('Missing target file; no files deleted: ' + missing)
    if not include_protected and any(item['protected'] for item in report):
        raise ValueError('Target is a reference or retained result; preserve by default. Explicit user scope is required for --include-protected')

    # Verify every target path and control destination before deleting anything
    audit_rel = '.studio/delete-audit.json'
    audit_path = dashboard.output_path(root, audit_rel)
    registry = dashboard.output_path(root, '.studio/project.json')
    before = registry.read_text(encoding='utf-8')
    targets = []
    for item in report:
        target = dashboard.output_path(root, item['path'])
        if target.is_symlink() or not target.is_file():
            raise ValueError('Target is not a regular in-project file: ' + item['path'])
        sha = dashboard.studio_meta.digest(target)
        size = target.stat().st_size
        targets.append((item, target, sha, size))

    now = datetime.now(timezone.utc).isoformat()
    if audit_path.exists():
        raw_audit = dashboard.load(audit_path)
        audit_log = raw_audit if isinstance(raw_audit, list) else [raw_audit]
    else:
        audit_log = []

    deleted_records = []
    entries = project.setdefault('archives', [])
    registry_changed = False

    for item, target, sha, size in targets:
        target.unlink()
        rec = {
            'path': item['path'],
            'sha256': sha,
            'bytes': size,
            'references': item['references'],
            'protected': item['protected'],
            'text_mentions': item['text_mentions'],
        }
        deleted_records.append(rec)

        entry = next((x for x in entries if x.get('path') == item['path']), None)
        if entry is None:
            entry = {'path': item['path'], 'history': []}
            entries.append(entry)
        entry.update(archived=True, deleted=True, deleted_at=now, reason=reason)
        entry.setdefault('history', []).append({
            'action': 'permanent-delete',
            'at': now,
            'reason': reason,
            'sha256': sha,
            'bytes': size,
            'audit': audit_rel,
        })
        registry_changed = True

    audit_log.append({
        'at': now,
        'reason': reason,
        'deleted': deleted_records,
    })
    dashboard.dump(audit_path, audit_log)

    if registry_changed:
        dashboard.dump(registry, project)
        try:
            if rebuild:
                dashboard.build(root, _locked=True)
            else:
                dashboard.read_project(root)
        except Exception:
            dashboard.atomic(registry, before)
            raise
    elif rebuild:
        dashboard.build(root, _locked=True)

    return {'deleted': deleted_records, 'audit': audit_rel}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['inspect', 'archive', 'restore', 'delete'])
    parser.add_argument('workspace', type=Path)
    parser.add_argument('--path', action='append', required=True, help='Exact project-relative image path; repeat for a batch')
    parser.add_argument('--reason', help='User request/reason, required for state changes')
    parser.add_argument('--include-protected', action='store_true', help='Only when user explicitly includes references/retained works')
    args = parser.parse_args()
    root = args.workspace.expanduser().resolve()
    try:
        if args.command == 'inspect': report = inspect(root, args.path)
        elif args.command == 'delete':
            if not args.reason: parser.error('delete requires --reason')
            report = delete(root, args.path, args.reason, args.include_protected)
        else:
            if not args.reason: parser.error('archive/restore requires --reason')
            report = update(root, args.path, args.reason, args.command == 'restore', args.include_protected)
        print(json.dumps(report, ensure_ascii=False, indent=2))
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.exit(1, 'Error: ' + str(error) + '\n')


if __name__ == '__main__': main()
