// A file has one classification even when several records describe it.
const assetsByPath = new Map();
function collectAsset(item) {
  if (item.path && item.asset && !item.asset.archived && !item.asset.deleted && !assetsByPath.has(item.path))
    assetsByPath.set(item.path, item);
}
catalog.forEach(collectAsset);
for (const task of project.tasks) {
  for (const step of task.steps || []) {
    for (const input of step.inputs || []) {
      const item = {...input, key:'input-file:'+input.path, title:input.role || input.path,
        task:task.id, step:step.id, taskTitle:task.title, model:step.model, version:step.version};
      if (!assetsByPath.has(item.path)) {
        collectAsset(item);
        if (assetsByPath.has(item.path)) byKey.set(item.key,item);
      }
    }
  }
}
const groupItems = [...assetsByPath.values()];
let groups, assignments, editingPath='', fileHandle=null, diskText='', baseline=JSON.stringify(project.categories), dirty=false;
const themeKey='reference-image-dashboard:theme';
function applyTheme(value) {
  const theme=['auto','light','dark'].includes(value)?value:'auto';
  document.documentElement.dataset.theme=theme;
  $('theme').value=theme;
}
let initialTheme='auto';
try { initialTheme=localStorage.getItem(themeKey); } catch {}
applyTheme(initialTheme);
$('theme').onchange=()=>{
  applyTheme($('theme').value);
  try { localStorage.setItem(themeKey,$('theme').value); } catch {}
};

function classification(item) { return assignments.get(item.path) || ['','']; }
function groupLabel([group,child]) { return group ? [group,child].filter(Boolean).join(' / ') : '未归类'; }
function compareGroups(a,b) {
  const [ag,ac]=classification(a), [bg,bc]=classification(b);
  return Number(!ag)-Number(!bg) || ag.localeCompare(bg,'zh-CN') || ac.localeCompare(bc,'zh-CN')
    || (ag<bg?-1:ag>bg?1:ac<bc?-1:ac>bc?1:0);
}
function options(id, first, choices, selected='') {
  const select=$(id);
  select.replaceChildren();
  for (const [value,label] of [['',first],...choices]) {
    const option=document.createElement('option');
    option.value=value;
    option.textContent=label;
    select.append(option);
  }
  select.value=choices.some(([value])=>value===selected)?selected:'';
}
function refreshFilters() {
  const names=[...groups.keys()].map(name=>[JSON.stringify(name),name]);
  options('groupFilter','全部形态',[...names,['""','未归类']],$('groupFilter').value);
  const group=JSON.parse($('groupFilter').value || 'null');
  const children=groups.get(group) || [];
  options('childFilter','全部类型',children.map(name=>[name,name]),$('childFilter').value);
  $('childFilter').disabled=!children.length;
}
function matchesGroup(item) {
  const [group,child]=classification(item);
  return (!$('groupFilter').value || $('groupFilter').value===JSON.stringify(group))
    && (!$('childFilter').value || $('childFilter').value===child);
}
function refreshEditor(group='',child='') {
  options('editGroup','未归类',[...groups.keys()].map(name=>[name,name]),group);
  const children=groups.get($('editGroup').value) || [];
  options('editChild','无二级分类',children.map(name=>[name,name]),child);
  for (const id of ['renameGroup','removeGroup','addChild']) $(id).disabled=!$('editGroup').value;
  for (const id of ['renameChild','removeChild']) $(id).disabled=!$('editChild').value;
  syncPickers();
}
function openEditor(item) {
  editingPath=item?.path || '';
  $('categoryTitle').textContent=item?'编辑形态 · '+item.title:'管理服装与形态';
  $('assignGroup').hidden=!item;
  refreshEditor(...(item?classification(item):[]));
  $('categoryDialog').showModal();
}
function addClassifyButton(card,item) {
  const button=document.createElement('button');
  button.textContent='编辑形态';
  button.onclick=()=>openEditor(item);
  card.querySelector('.actions').append(button);
}
function changed() {
  dirty=true;
  $('categoryStatus').textContent='有未保存的分类修改。';
  refreshFilters();
  render();
}
async function editCategory(level,action) {
  let group=$('editGroup').value, child=$('editChild').value;
  const isGroup=level==='Group', old=isGroup?group:child;
  const label=isGroup?'形态':'素材类型';
  let name='';
  if (action==='remove') {
    if (!await ask('删除分类','删除“'+old+'”分类？受影响的素材将回到'+(isGroup?'未归类。':'所属形态。'))) return;
  } else {
    name=(await ask(label+'名称','输入新的分类名称。',action==='rename'?old:''))?.trim();
    if (!name || (action==='rename' && name===old)) return;
    if (isGroup?groups.has(name):groups.get(group).includes(name)) {
      $('categoryStatus').textContent='该名称已存在。';
      return;
    }
  }
  if (isGroup) {
    const children=action==='add'?[]:groups.get(group);
    if (action!=='add') groups.delete(group);
    if (name) groups.set(name,children);
  } else {
    const children=groups.get(group);
    if (action!=='add') children.splice(children.indexOf(child),1);
    if (name) children.push(name);
  }
  if (action!=='add') {
    for (const [path,[g,c]] of assignments) {
      if (g!==group || (!isGroup && c!==child)) continue;
      if (isGroup && !name) assignments.delete(path);
      else assignments.set(path,isGroup?[name,c]:[group,name]);
    }
  }
  refreshEditor(isGroup?name:group,isGroup?'':name);
  changed();
}
function loadCategories(data) {
  const dict=value=>value && typeof value==='object' && !Array.isArray(value);
  const validName=value=>typeof value==='string' && value.trim().length>0;
  if (data?.version!==1 || !dict(data.groups) || !dict(data.assignments)) throw Error('分类文件格式无效');
  const nextGroups=new Map(Object.entries(data.groups)), nextAssignments=new Map(Object.entries(data.assignments));
  for (const [name,children] of nextGroups) {
    if (!validName(name) || !Array.isArray(children) || !children.every(validName) || new Set(children).size!==children.length)
      throw Error('形态或素材类型无效');
  }
  for (const [path,pair] of nextAssignments) {
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..') || path.split('/')[0].includes(':') ||
        !Array.isArray(pair) || pair.length!==2 || !nextGroups.has(pair[0]) ||
        (pair[1]!=='' && !nextGroups.get(pair[0]).includes(pair[1]))) throw Error('素材分类无效：'+path);
  }
  groups=nextGroups;
  assignments=nextAssignments;
}
loadCategories(project.categories);
refreshFilters();
$('groupFilter').onchange=()=>{ $('childFilter').value=''; refreshFilters(); render(); };
$('childFilter').onchange=render;
$('manageGroups').onclick=()=>openEditor();
$('categoryClose').onclick=()=>$('categoryDialog').close();
$('editGroup').onchange=()=>refreshEditor($('editGroup').value);
$('editChild').onchange=()=>refreshEditor($('editGroup').value,$('editChild').value);
for (const level of ['Group','Child']) {
  for (const action of ['add','rename','remove']) $(action+level).onclick=()=>editCategory(level,action);
}
$('assignGroup').onclick=()=>{
  const group=$('editGroup').value;
  if (group) assignments.set(editingPath,[group,$('editChild').value]);
  else assignments.delete(editingPath);
  changed();
  $('categoryStatus').textContent='已应用到此素材。请保存分类文件。';
};
async function openCategoryFile(file,handle) {
  const raw=await file.text();
  loadCategories(JSON.parse(raw));
  fileHandle=handle;
  diskText=raw;
  baseline=JSON.stringify(JSON.parse(raw));
  dirty=false;
  refreshFilters();
  refreshEditor(...(assignments.get(editingPath)||[]));
  render();
  $('categoryStatus').textContent='已载入 '+file.name;
}
function fileError(error) {
  if (error.name!=='AbortError') $('categoryStatus').textContent='操作失败：'+error.message;
}
$('openGroups').onclick=async()=>{
  if (dirty && !await ask('打开分类文件','载入文件将替换当前未保存的修改。继续吗？')) return;
  try {
    if (!window.showOpenFilePicker) { $('categoryUpload').click(); return; }
    const [handle]=await window.showOpenFilePicker({types:[{description:'分类 JSON',accept:{'application/json':['.json']}}]});
    await openCategoryFile(await handle.getFile(),handle);
  } catch(error) { fileError(error); }
};
$('categoryUpload').onchange=async event=>{
  try {
    const file=event.target.files[0];
    if (file) await openCategoryFile(file,null);
  } catch(error) { fileError(error); }
  event.target.value='';
};
function categoryJSON() {
  return JSON.stringify({version:1,groups:Object.fromEntries(groups),assignments:Object.fromEntries(assignments)},null,2)+'\n';
}
$('exportGroups').onclick=()=>downloadCategories(categoryJSON());
$('saveGroups').onclick=async()=>{
  const raw=categoryJSON();
  try {
    if (!fileHandle && window.showSaveFilePicker) {
      const handle=await window.showSaveFilePicker({suggestedName:'categories.json',types:[{description:'分类 JSON',accept:{'application/json':['.json']}}]});
      const existing=await (await handle.getFile()).text();
      if (existing && JSON.stringify(JSON.parse(existing))!==baseline)
        throw Error('目标文件与载入的分类不同。请打开最新文件，或使用“导出副本”。');
      fileHandle=handle;
      diskText=existing;
    }
    if (fileHandle) {
      if (await (await fileHandle.getFile()).text()!==diskText) throw Error('磁盘分类已变更。请先导出当前修改或重新载入分类文件。');
      const stream=await fileHandle.createWritable();
      await stream.write(raw);
      await stream.close();
      diskText=raw;
      baseline=JSON.stringify(JSON.parse(raw));
      $('categoryStatus').textContent='已写入 '+fileHandle.name+'。重新 build 后，快照将包含这些分类。';
    } else {
      downloadCategories(raw);
    }
    dirty=categoryJSON()!==raw;
  } catch(error) { fileError(error); }
};
function downloadCategories(raw) {
  const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;
  link.download='categories.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
  $('categoryStatus').textContent='已请求下载。将 categories.json 放入项目的 .studio 目录后重新 build。';
}
window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
