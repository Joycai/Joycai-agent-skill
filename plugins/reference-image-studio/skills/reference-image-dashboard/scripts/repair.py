#!/usr/bin/env python3
"""Diagnose and repair legacy or inconsistent studio project manifests (Python 3.9+, stdlib)."""
import copy
from datetime import datetime
import json
import os
from pathlib import Path
import re

DEFAULT_SCAN_ROOTS = ['references', 'inputs', 'tasks', 'retained']


def _safe_dir_name(value):
    cleaned = re.sub(r'[^A-Za-z0-9._-]+', '-', str(value)).strip('.-_')
    return cleaned or 'recovered-task'


def _is_nonempty_str(value):
    return isinstance(value, str) and bool(value.strip())


def _backup_name(rel_path):
    return rel_path.replace('/', '__')


def _discover_tasks(dashboard_mod, root):
    """Find task.json files inside root, skipping reserved dirs and escaping symlinks."""
    found = {}
    root_resolved = root.resolve()
    for dirpath, dirnames, filenames in os.walk(root_resolved, followlinks=False):
        current = Path(dirpath)
        rel_dir = current.relative_to(root_resolved)
        if not rel_dir.parts:
            dirnames[:] = sorted(d for d in dirnames if d not in dashboard_mod.RESERVED and not d.startswith('.'))
        else:
            dirnames[:] = sorted(d for d in dirnames if not d.startswith('.'))
        if 'task.json' not in filenames:
            continue
        candidate = current / 'task.json'
        try:
            resolved = candidate.resolve()
            if not resolved.is_relative_to(root_resolved) or not resolved.is_file():
                continue
            rel = candidate.relative_to(root_resolved).as_posix()
            data = dashboard_mod.load(resolved)
        except (OSError, ValueError, TypeError):
            continue
        if isinstance(data, dict) and _is_nonempty_str(data.get('id')):
            found[rel] = data
    return found


def _collect_outputs(tasks):
    outputs = {}
    by_path = {}
    for task in tasks:
        if not isinstance(task, dict) or not _is_nonempty_str(task.get('id')):
            continue
        tid = task['id']
        for step in task.get('steps', []):
            if not isinstance(step, dict) or not _is_nonempty_str(step.get('id')):
                continue
            sid = step['id']
            for output in step.get('outputs', []):
                if not isinstance(output, dict) or not _is_nonempty_str(output.get('id')):
                    continue
                oid = output['id']
                key = (tid, sid, oid)
                outputs[key] = output
                path = output.get('path')
                if _is_nonempty_str(path):
                    by_path.setdefault(path, []).append(key)
    return outputs, by_path


def _match_output(dashboard_mod, root, item, outputs, by_path, sha_index):
    """Return a unique (task, step, output) matching item['path'] or its SHA-256."""
    path = item.get('path')
    if _is_nonempty_str(path):
        hits = by_path.get(path, [])
        if len(hits) == 1:
            return hits[0]
        try:
            target = dashboard_mod.local(root, path)
            if target.is_file():
                target_sha = dashboard_mod.studio_meta.digest(target)
                sha_hits = sha_index.get(target_sha, [])
                if len(sha_hits) == 1:
                    return sha_hits[0]
        except (OSError, ValueError):
            pass
    return None


def _build_sha_index(dashboard_mod, root, outputs):
    index = {}
    for key, output in outputs.items():
        path = output.get('path')
        if not _is_nonempty_str(path):
            continue
        try:
            target = dashboard_mod.local(root, path)
            if target.is_file():
                digest = dashboard_mod.studio_meta.digest(target)
                index.setdefault(digest, []).append(key)
        except (OSError, ValueError):
            continue
    return index


def _valid_origin(origin, outputs):
    if not isinstance(origin, dict):
        return False
    for key in ('task', 'step', 'output'):
        if not _is_nonempty_str(origin.get(key)):
            return False
    return (origin['task'], origin['step'], origin['output']) in outputs


def _diagnose(dashboard_mod, root):
    project_rel = '.studio/project.json'
    actions = []
    unfixable = []
    writes = {}
    created = set()

    try:
        project_path = root / project_rel
        if project_path.is_symlink():
            raise ValueError('项目登记表不能是符号链接。')
        if not project_path.is_file():
            raise ValueError('缺少 .studio/project.json。')
        raw_project = dashboard_mod.load(project_path)
    except (OSError, ValueError, TypeError) as error:
        return {
            'valid': False,
            'can_apply': False,
            'actions': [],
            'unfixable': [{'file': project_rel, 'message': str(error)}],
            'writes': {},
            'created': set(),
        }

    if not isinstance(raw_project, dict):
        return {
            'valid': False,
            'can_apply': False,
            'actions': [],
            'unfixable': [{'file': project_rel, 'message': 'project.json 顶层必须是 JSON 对象。'}],
            'writes': {},
            'created': set(),
        }

    project = copy.deepcopy(raw_project)
    project_dirty = False

    # 1. Defaults & schema_version
    if 'schema_version' not in project:
        project['schema_version'] = 1
        project_dirty = True
        actions.append({
            'code': 'fill_default',
            'file': project_rel,
            'summary': '补全 schema_version 为 1',
            'detail': '旧 project.json 缺少 schema_version 字段。',
        })
    elif type(project.get('schema_version')) is not int or project['schema_version'] != 1:
        unfixable.append({
            'file': project_rel,
            'message': f"不支持的 schema_version: {project.get('schema_version')!r}",
        })

    if not _is_nonempty_str(project.get('title')):
        project['title'] = root.name
        project_dirty = True
        actions.append({
            'code': 'fill_default',
            'file': project_rel,
            'summary': f'补全项目标题为 {root.name}',
            'detail': 'project.json 缺少或为空的 title 字段。',
        })

    for field, default_val in (
        ('references', []),
        ('tasks', []),
        ('retained', []),
        ('scan_roots', list(DEFAULT_SCAN_ROOTS)),
    ):
        if field not in project:
            project[field] = copy.deepcopy(default_val)
            project_dirty = True
            actions.append({
                'code': 'fill_default',
                'file': project_rel,
                'summary': f'补全默认字段 {field}',
                'detail': f'project.json 缺少 {field} 数组。',
            })
        elif not isinstance(project[field], list):
            unfixable.append({
                'file': project_rel,
                'message': f'{field} 必须是数组。',
            })

    # Deduplicate archive entries by path (prefer deleted=True, else latest entry)
    archives = project.get('archives')
    if isinstance(archives, list):
        by_archive_path = {}
        order = []
        dup_paths = []
        for entry in archives:
            if not isinstance(entry, dict) or not _is_nonempty_str(entry.get('path')):
                continue
            p = entry['path']
            if p not in by_archive_path:
                by_archive_path[p] = entry
                order.append(p)
            else:
                dup_paths.append(p)
                prev = by_archive_path[p]
                if entry.get('deleted') is True or prev.get('deleted') is not True:
                    by_archive_path[p] = entry
        if dup_paths:
            invalid_entries = [e for e in archives if not isinstance(e, dict) or not _is_nonempty_str(e.get('path'))]
            project['archives'] = [by_archive_path[p] for p in order] + invalid_entries
            project_dirty = True
            actions.append({
                'code': 'dedupe_archives',
                'file': project_rel,
                'summary': f'去重 {len(dup_paths)} 条重复 archives 记录',
                'detail': ', '.join(sorted(set(dup_paths))),
            })

    if unfixable:
        return {
            'valid': False,
            'can_apply': False,
            'actions': actions,
            'unfixable': unfixable,
            'writes': {},
            'created': set(),
        }

    # 2. Load tasks, prune missing project.tasks paths, discover unregistered task.json files
    valid_task_entries = []
    removed_task_paths = []
    for name in project['tasks']:
        if not _is_nonempty_str(name):
            removed_task_paths.append(str(name))
            continue
        try:
            target = dashboard_mod.local(root, name)
        except ValueError as error:
            unfixable.append({'file': project_rel, 'message': f'tasks 路径无效: {name} ({error})'})
            continue
        if not target.is_file():
            removed_task_paths.append(name)
            continue
        valid_task_entries.append(name)

    if removed_task_paths:
        project['tasks'] = valid_task_entries
        project_dirty = True
        actions.append({
            'code': 'prune_missing_tasks',
            'file': project_rel,
            'summary': f'移除 {len(removed_task_paths)} 条不存在的 tasks 路径',
            'detail': ', '.join(removed_task_paths),
        })

    loaded_task_paths = []
    task_map = {}  # rel_path -> dict
    tasks_by_id = {}  # task_id -> rel_path
    seen_resolved = set()
    auto_paths = [p.relative_to(root).as_posix() for p in sorted((root / 'tasks').glob('*/task.json'))]
    for rel in list(dict.fromkeys(list(project['tasks']) + auto_paths)):
        try:
            target = dashboard_mod.local(root, rel)
            if not target.is_file() or target in seen_resolved:
                continue
            seen_resolved.add(target)
            data = dashboard_mod.load(target)
        except (OSError, ValueError, TypeError) as error:
            unfixable.append({'file': rel, 'message': f'无法读取任务清单: {error}'})
            continue
        if not isinstance(data, dict):
            unfixable.append({'file': rel, 'message': 'task.json 顶层必须是 JSON 对象。'})
            continue
        loaded_task_paths.append(rel)
        task_map[rel] = copy.deepcopy(data)
        if _is_nonempty_str(data.get('id')):
            tasks_by_id[data['id']] = rel

    # Collect referenced task ids from references & retained
    referenced_task_ids = set()
    for kind in ('references', 'retained'):
        for item in project.get(kind, []):
            if isinstance(item, dict) and isinstance(item.get('origin'), dict):
                tid = item['origin'].get('task')
                if _is_nonempty_str(tid):
                    referenced_task_ids.add(tid)

    # Discover unregistered task.json files in legacy directories (e.g. generations/, edits/)
    discovered = _discover_tasks(dashboard_mod, root)
    existing_task_rels = set(loaded_task_paths)
    added_tasks = []
    for rel, data in sorted(discovered.items()):
        if rel in existing_task_rels:
            continue
        tid = data.get('id')
        if tid in referenced_task_ids and tid not in tasks_by_id:
            project['tasks'].append(rel)
            project_dirty = True
            existing_task_rels.add(rel)
            loaded_task_paths.append(rel)
            task_map[rel] = copy.deepcopy(data)
            tasks_by_id[tid] = rel
            added_tasks.append(rel)

    if added_tasks:
        actions.append({
            'code': 'register_discovered_tasks',
            'file': project_rel,
            'summary': f'补充登记 {len(added_tasks)} 个未注册的旧任务清单',
            'detail': ', '.join(added_tasks),
        })

    # 3. Repair dangling origins in references and retained
    tasks_list = [task_map[rel] for rel in loaded_task_paths]
    outputs, by_path = _collect_outputs(tasks_list)
    sha_index = None  # lazily computed only if needed
    dirty_tasks = set()

    def get_sha_index():
        nonlocal sha_index
        if sha_index is None:
            sha_index = _build_sha_index(dashboard_mod, root, outputs)
        return sha_index

    for kind in ('references', 'retained'):
        for item in project.get(kind, []):
            if not isinstance(item, dict):
                continue
            origin = item.get('origin')
            needs_fix = (kind == 'retained' and not _valid_origin(origin, outputs)) or (
                kind == 'references' and origin is not None and not _valid_origin(origin, outputs)
            )
            if not needs_fix:
                continue

            matched = _match_output(dashboard_mod, root, item, outputs, by_path, get_sha_index())
            if matched:
                tid, sid, oid = matched
                item['origin'] = {'task': tid, 'step': sid, 'output': oid}
                project_dirty = True
                actions.append({
                    'code': 'fix_origin',
                    'file': project_rel,
                    'summary': f'修正 {kind}「{item.get("id", "?")}」的 origin 引用',
                    'detail': f'匹配到已有输出 {tid} / {sid} / {oid}。',
                })
                continue

            if kind == 'references':
                del item['origin']
                project_dirty = True
                actions.append({
                    'code': 'remove_reference_origin',
                    'file': project_rel,
                    'summary': f'移除参考图「{item.get("id", "?")}」的失效 origin',
                    'detail': f'找不到原任务输出 {origin}；保留参考图记录本身。',
                })
                continue

            # kind == 'retained': must have a valid task/step/output
            item_path = item.get('path')
            try:
                dashboard_mod.local(root, item_path)
            except ValueError as error:
                unfixable.append({
                    'file': project_rel,
                    'message': f'retained「{item.get("id", "?")}」的 path 无效: {error}',
                })
                continue

            orig_dict = origin if isinstance(origin, dict) else {}
            tid = orig_dict['task'].strip() if _is_nonempty_str(orig_dict.get('task')) else f"recovered-{item.get('id', 'item')}"
            sid = orig_dict['step'].strip() if _is_nonempty_str(orig_dict.get('step')) else 'recovered-01'
            oid = orig_dict['output'].strip() if _is_nonempty_str(orig_dict.get('output')) else 'O001'

            if tid in tasks_by_id:
                task_rel = tasks_by_id[tid]
                task_obj = task_map[task_rel]
                steps = task_obj.setdefault('steps', [])
                step_obj = next((s for s in steps if isinstance(s, dict) and s.get('id') == sid), None)
                if step_obj is None:
                    step_obj = {
                        'id': sid,
                        'version': sid,
                        'status': 'completed',
                        'outputs': [],
                    }
                    steps.append(step_obj)
                outs = step_obj.setdefault('outputs', [])
                out_obj = next((o for o in outs if isinstance(o, dict) and o.get('id') == oid), None)
                if out_obj is None:
                    out_obj = {'id': oid, 'path': item_path}
                    outs.append(out_obj)
                else:
                    out_obj['path'] = item_path
                dirty_tasks.add(task_rel)
                outputs[(tid, sid, oid)] = out_obj
                by_path.setdefault(item_path, []).append((tid, sid, oid))
                item['origin'] = {'task': tid, 'step': sid, 'output': oid}
                project_dirty = True
                actions.append({
                    'code': 'recover_retained_origin',
                    'file': task_rel,
                    'summary': f'在任务「{tid}」补回缺失输出 {sid}/{oid}',
                    'detail': f'供保留作品「{item.get("id", "?")}」关联原图 {item_path}。',
                })
            else:
                safe_dir = _safe_dir_name(tid)
                task_rel = f'tasks/{safe_dir}/task.json'
                suffix = 2
                while task_rel in task_map or (root / task_rel).exists():
                    task_rel = f'tasks/{safe_dir}-{suffix}/task.json'
                    suffix += 1
                new_task = {
                    'id': tid,
                    'title': item.get('title') if _is_nonempty_str(item.get('title')) else tid,
                    'kind': 'recovered',
                    'status': 'completed',
                    'steps': [
                        {
                            'id': sid,
                            'version': sid,
                            'status': 'completed',
                            'note': '由 Framebase 修复功能根据 retained 记录补建的占位任务。',
                            'outputs': [{'id': oid, 'path': item_path}],
                        }
                    ],
                }
                task_map[task_rel] = new_task
                tasks_by_id[tid] = task_rel
                loaded_task_paths.append(task_rel)
                dirty_tasks.add(task_rel)
                created.add(task_rel)
                outputs[(tid, sid, oid)] = new_task['steps'][0]['outputs'][0]
                by_path.setdefault(item_path, []).append((tid, sid, oid))
                item['origin'] = {'task': tid, 'step': sid, 'output': oid}
                project_dirty = True
                if not task_rel.startswith('tasks/') or task_rel.count('/') != 2:
                    project['tasks'].append(task_rel)
                actions.append({
                    'code': 'recover_retained_origin',
                    'file': task_rel,
                    'summary': f'补建占位任务清单 {tid}',
                    'detail': f'原任务缺失，为保留作品「{item.get("id", "?")}」补回 {sid}/{oid} → {item_path}。',
                })

    if project_dirty:
        writes[project_rel] = project
    for task_rel in sorted(dirty_tasks):
        writes[task_rel] = task_map[task_rel]

    # 4. Validate repaired candidate in memory
    candidate_tasks = [task_map[rel] for rel in loaded_task_paths]
    if not unfixable:
        try:
            dashboard_mod.validate(project, candidate_tasks)
            dashboard_mod.validate_paths(root, project)
            dashboard_mod.validate_copies(root, project, candidate_tasks)
        except (ValueError, OSError, KeyError, TypeError, AttributeError) as error:
            unfixable.append({'file': project_rel, 'message': str(error)})

    valid = not actions and not unfixable
    can_apply = bool(actions) and not unfixable
    return {
        'valid': valid,
        'can_apply': can_apply,
        'actions': actions,
        'unfixable': unfixable,
        'writes': writes,
        'created': created,
    }


def diagnose_and_repair(dashboard_mod, root, apply=False):
    root = Path(root).expanduser().resolve()
    if not apply:
        plan = _diagnose(dashboard_mod, root)
        return {
            'valid': plan['valid'],
            'applied': False,
            'can_apply': plan['can_apply'],
            'actions': plan['actions'],
            'unfixable': plan['unfixable'],
            'backups': [],
        }

    with dashboard_mod.studio_meta.locked(root):
        plan = _diagnose(dashboard_mod, root)
        if plan['valid']:
            return {
                'valid': True,
                'applied': False,
                'can_apply': False,
                'actions': [],
                'unfixable': [],
                'backups': [],
            }
        if not plan['can_apply'] or plan['unfixable']:
            messages = '; '.join(item['message'] for item in plan['unfixable']) or '没有可自动应用的修复项'
            raise ValueError(messages)

        stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
        backups = []
        originals = {}
        created_paths = []

        # Back up every existing file before modifying anything
        for rel in sorted(plan['writes']):
            target = dashboard_mod.output_path(root, rel)
            if rel in plan['created']:
                created_paths.append(target)
                continue
            if target.exists():
                raw = target.read_bytes()
                originals[target] = raw
                backup_base = _backup_name(rel)
                backup_rel = f'.studio/backups/{backup_base}.{stamp}.bak'
                backup_path = dashboard_mod.output_path(root, backup_rel)
                suffix = 2
                while backup_path.exists():
                    backup_rel = f'.studio/backups/{backup_base}.{stamp}-{suffix}.bak'
                    backup_path = dashboard_mod.output_path(root, backup_rel)
                    suffix += 1
                dashboard_mod.atomic(backup_path, raw)
                backups.append(backup_rel)

        try:
            for rel, data in plan['writes'].items():
                dashboard_mod.dump(dashboard_mod.output_path(root, rel), data)
            # Re-read and validate on disk to guarantee a clean project
            dashboard_mod.read_project(root)
        except Exception:
            for target, raw in originals.items():
                dashboard_mod.atomic(target, raw)
            for target in created_paths:
                try:
                    target.unlink(missing_ok=True)
                except OSError:
                    pass
            raise

        return {
            'valid': True,
            'applied': True,
            'can_apply': False,
            'actions': plan['actions'],
            'unfixable': [],
            'backups': backups,
        }
