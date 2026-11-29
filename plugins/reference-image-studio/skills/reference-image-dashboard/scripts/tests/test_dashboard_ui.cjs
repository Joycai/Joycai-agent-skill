// Dependency-free interaction smoke test against a built dashboard snapshot.
// node test_dashboard_ui.cjs /path/to/workspace/dashboard/index.html
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
class Element {
  constructor(){this.value='';this.children=[];this.style={setProperty(){}};this.open=false;this.q={};this.dataset={};this.classes=new Set();this.classList={toggle:(name,on)=>{const enabled=on??!this.classes.has(name);enabled?this.classes.add(name):this.classes.delete(name);return enabled}}}
  replaceChildren(...items){this.children=items}append(...items){this.children.push(...items)}
  get options(){return this.children} get lastElementChild(){return this.children.at(-1)}
  setAttribute(name,value){this[name]=value}
  querySelector(key){return this.q[key]??=new Element()}
  querySelectorAll(key){const attr=key==='button'?'tab':'image';return [...(this.innerHTML||'').matchAll(new RegExp(`data-${attr}="([^"]+)"`,'g'))].map(m=>{const e=new Element();e.dataset[attr]=m[1];return e})}
  showModal(){this.open=true}close(){this.open=false}addEventListener(){}scrollIntoView(){}
}
const elements={};const context={document:{documentElement:new Element(),querySelector(){return new Element()},querySelectorAll(){return []},getElementById(id){return elements[id]??=new Element()},createElement(){return new Element()},addEventListener(){}},localStorage:{getItem(){return null},setItem(){}},navigator:{clipboard:{async writeText(){}}},window:{addEventListener(){},confirm(){return true},prompt(){}},location:{reload(){}}};
for(const id of ['model','state'])context.document.getElementById(id).value=id==='model'?'all':'confirmed';
vm.createContext(context);const html=fs.readFileSync(process.argv[2],'utf8');
context.document.getElementById('project-data').textContent=html.match(/<script id="project-data" type="application\/json">([\s\S]*?)<\/script>/)[1];
const script=html.split('<script>')[1].split('</script>')[0];vm.runInContext(script,context);
const run=code=>vm.runInContext(code,context);
assert.equal(run("tab"),"cover");
run("tab='references';render()");
assert.equal(elements.grid.children.length,run("project.references.filter(x=>x.status==='confirmed').length")||1);
run("tab='tasks';render()");const all=run('visible().length');assert(all>=1);
run("$('model').value=catalog.find(x=>x.section==='tasks'&&x.model)?.model||'all';render()");assert(run('visible().every(x=>$(\'model\').value===\'all\'||x.model===$(\'model\').value)'));
run("$('model').value='all';$('search').value='definitely-no-match-76591';render()");assert.equal(run('visible().length'),0);
run("$('search').value='';render()");
const images=run("catalog.filter(x=>x.section==='tasks'&&x.asset?.exists&&x.asset?.image).length");
if(images>=2){run("selected=new Set(catalog.filter(x=>x.section==='tasks'&&x.asset?.exists&&x.asset?.image).slice(0,2).map(x=>x.key));save();$('compare').onclick()");assert.equal(elements.viewer.open,true);assert.equal(elements.view.style.gridTemplateColumns,'repeat(2,minmax(0,1fr))');run("$('viewclose').onclick();$('clear').onclick()");assert.equal(elements.compare.disabled,true)}
if(run('project.retained.length')){run("showDetails(catalog.find(x=>x.section==='retained'))");assert.equal(elements.detail.open,true);assert(run("$('detailbody').innerHTML.includes(esc(project.retained[0].origin.task))"));const prompt=run("taskMap.get(project.retained[0].origin.task).steps.find(s=>s.id===project.retained[0].origin.step).prompt.text");assert(elements.detailbody.innerHTML.includes(run('esc('+JSON.stringify(prompt)+')')))}
run("tab='unregistered';render()");assert.equal(run('visible().length'),run('project.unregistered.length'));
console.log('Passed: confirmed-reference filtering, task/model/search filters, comparison, clearing, retained provenance/prompt, unregistered separation.');

run("tab='archived';$('model').value='all';$('search').value='';render()");assert(run("visible().every(x=>x.asset.archived)"));assert(run("catalog.filter(x=>x.section==='tasks').every(x=>!x.asset?.archived)"));
console.log('Passed: archived items separated from active tasks.');

if(run('project.documents.length')){
  run("tab='documents';render()");
  assert.equal(run('visible().length'),run('project.documents.length'));
  run("var doc=visible()[0];$('category').value=doc.category;render()");
  assert(run('visible().every(x=>x.category===doc.category)'));
  run("$('search').value=doc.text.trim().split('\\n')[0];render()");
  assert(run('visible().includes(doc)'));
  run('showDetails(doc)');
  assert.equal(elements.detail.open,true);
  assert(run("$('detailbody').innerHTML.includes(esc(doc.text))"));
  assert(run("!doc.asset.exists||$('detailbody').innerHTML.includes(esc(doc.asset.url))"));
  console.log('Passed: Markdown category, full-text search, and escaped preview.');
}

run("tab='deleted';render()");
assert(run("visible().every(x=>x.asset.deleted)"));
assert.equal(run("new Set(visible().map(x=>x.path)).size"),run("(project.archives||[]).filter(x=>x.deleted).length"));
assert(run("catalog.filter(x=>x.section==='archived').every(x=>!x.asset.deleted)"));
if(run('visible().length')){
  assert(elements.grid.children.every(x=>x.innerHTML.includes('已删除')&&!x.innerHTML.includes('文件缺失')));
  run("showDetails(visible()[0])");assert(elements.detailbody.innerHTML.includes('已删除'));
}
console.log('Passed: deleted results separated from archived items, history retained.');

run("tab='groups';$('search').value='';render()");
assert.equal(run("new Set(groupItems.map(item=>item.path)).size"),run('groupItems.length'));
assert.equal(run("document.documentElement.dataset.theme"),'auto');
run("$('theme').value='dark';$('theme').onchange()");
assert.equal(run("document.documentElement.dataset.theme"),'dark');
async function checkEditor(){
await run("ask=()=> '测试形态';$('addGroup').onclick()");
await run("ask=()=> '测试类型';$('addChild').onclick()");
run("var groupedItem=groupItems[0];editingPath=groupedItem.path;$('assignGroup').onclick()");
assert.equal(run('groupLabel(classification(groupedItem))'),'测试形态 / 测试类型');
await run("ask=()=> '新类型';$('renameChild').onclick()");
run("$('groupFilter').value=JSON.stringify('测试形态');$('groupFilter').onchange()");
assert.equal(run("visible().length"),1);
assert.equal(run("classification(groupedItem)[1]"),'新类型');
await run("ask=()=>true;$('removeChild').onclick()");
assert.equal(run("classification(groupedItem)[1]"),'');
await run("$('removeGroup').onclick()");
assert.equal(run("assignments.has(groupedItem.path)"),false);
console.log('Passed: theme, grouped assets, filtering, editing and reassignment.');

}
async function checkCategorySave() {
  let disk=run('categoryJSON()');
  context.testFile={
    name:'categories.json',
    getFile:async()=>({text:async()=>disk}),
    createWritable:async()=>({write:async raw=>{disk=raw},close:async()=>{}}),
  };
  await run('testFile.getFile().then(file=>openCategoryFile(file,testFile))');
  await run("ask=()=> '保存测试';$('addGroup').onclick()");
  await run("$('saveGroups').onclick()");
  assert(Object.hasOwn(JSON.parse(disk).groups,'保存测试'));
  disk+=' ';
  await run("ask=()=> '其他修改';$('addGroup').onclick()");
  await run("$('saveGroups').onclick()");
  assert(!Object.hasOwn(JSON.parse(disk).groups,'其他修改'));
  assert(elements.categoryStatus.textContent.includes('磁盘分类已变更'));
  console.log('Passed: JSON file save and detection of external changes.');
}
checkEditor().then(checkCategorySave).catch(error=>{console.error(error);process.exitCode=1});
