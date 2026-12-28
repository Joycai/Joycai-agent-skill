const sections={cover:'角色概览',...(project.meta?{samples:'样本库'}:{}),groups:'服装与形态',references:'可信参考',documents:'设定资料',tasks:'创作记录',retained:'保留成果',unregistered:'未登记素材',archived:'已归档',deleted:'已删除'};
let expanded=true;
function navigate(section,group='',child=''){
  tab=section;
  $('groupFilter').value=group;
  refreshFilters();
  $('childFilter').value=child;
  $('model').value='all';
  $('sampleCategory').value=$('decision').value='';
  $('search').value='';
  if(section==='groups')expanded=true;
  render();
  window.scrollTo(0,0);
}
function action(label,callback,cls=''){
  const b=document.createElement('button'); b.type='button'; b.textContent=label;b.className=cls;b.onclick=callback;return b;
}
function navigation(){
  const nav=$('nav');nav.replaceChildren();
  for(const [key,label] of Object.entries(sections)){
    if(key==='groups'){
      const tree=document.createElement('details');tree.open=expanded;
      tree.ontoggle=()=>{if(tree.isConnected)expanded=tree.open};
      const head=document.createElement('summary');head.textContent=label;tree.append(head);
      const menu=document.createElement('div');menu.className='subnav';
      for(const opt of $('groupFilter').options){
        const current=tab===key && opt.value===$('groupFilter').value;
        menu.append(action(opt.textContent,()=>navigate(key,opt.value),current?'active':''));
      }
      tree.append(menu);nav.append(tree);
    }else nav.append(action(label,()=>navigate(key),tab===key?'active':''));
  }
  const path=$('crumb');path.replaceChildren(action(project.title,()=>navigate('cover')));
  function part(label,callback){
    const sep=document.createElement('span');sep.textContent='/';sep.setAttribute('aria-hidden','true');
    path.append(sep,action(label,callback));
  }
  part(sections[tab],()=>navigate(tab));
  if(tab==='cover' && $('search').value.trim())part('搜索结果',()=>{});
  if(tab==='groups' && $('groupFilter').value){
    const value=$('groupFilter').value;
    part(JSON.parse(value)||'未归类',()=>navigate('groups',value));
    if($('childFilter').value)part($('childFilter').value,()=>{});
  }
  path.lastElementChild.setAttribute('aria-current','page');
}
function coverItems(){
  const config=project.cover||{};
  const refs=catalog.filter(x=>x.section==='references' && x.status==='confirmed' && x.asset?.exists && x.asset.image);
  const images=Array.isArray(config.concept_refs)?config.concept_refs.map(id=>refs.find(x=>x.id===id)).filter(Boolean):refs.filter(x=>/概念|设定|原画|concept|character/i.test([x.title,x.category,x.path].join(' '))).slice(0,4);
  const docs=catalog.filter(x=>x.section==='documents' && x.asset?.exists && !x.asset.archived && !x.asset.deleted);
  const doc=config.character_document?docs.find(x=>x.path===config.character_document):docs.find(x=>x.status==='confirmed' && /角色|人设|人物|character/i.test([x.title,x.category,x.path].join(' ')));
  return {doc,images};
}
function imageButton(item){
  const button=action('',()=>showImages([item]),'studio-image');
  button.innerHTML='<img loading="lazy" src="'+esc(item.asset.thumb)+'" alt="'+esc(item.title)+'">';
  return button;
}
function renderCover(){
  const {doc,images}=coverItems(), hero=document.createElement('article');
  hero.className='character-cover';
  const copy=document.createElement('div');
  const excerpt=(doc?.text||'').split(/\r?\n/).map(s=>s.trim()).filter(s=>s && !/^(#|---|\||!\[)/.test(s)).join(' ').slice(0,260);
  copy.innerHTML='<small>角色概览</small><h1>'+esc(project.cover?.name||project.title)+'</h1><p>'+esc(excerpt||doc?.scope||'尚未收录角色介绍。')+'</p>';
  if(doc)copy.append(action('阅读角色设定 ↗',()=>showDocument(doc)));
  hero.append(copy);if(images.length)hero.append(imageButton(images[0]));
  const body=$('landing');body.replaceChildren(hero);
  const heading=document.createElement('h2');heading.textContent='人设概念图';body.append(heading);
  const gallery=document.createElement('div');gallery.className='concepts';
  for(const image of images){const figure=document.createElement('figure'),caption=document.createElement('figcaption');caption.textContent=image.title;figure.append(imageButton(image),caption);gallery.append(figure)}
  if(!images.length)gallery.textContent='暂无已确认的概念参考图。';
  body.append(gallery);
  appendAlbums(body);
}
function appendAlbums(body,featured=false){
  if(featured){
    const image=groupItems.find(item=>classification(item)[0] && item.asset?.image && item.asset.exists);
    if(image){
      const name=classification(image)[0], hero=document.createElement('article');
      hero.className='character-cover';
      const copy=document.createElement('div');
      copy.innerHTML='<small>造型选看</small><h2>'+esc(name)+'</h2><p>'+esc(image.title)+'</p>';
      copy.append(action('翻开图集 ↗',()=>navigate('groups',JSON.stringify(name))));
      hero.append(copy,imageButton(image));body.append(hero);
    }
  }
  const heading=document.createElement('h2');heading.textContent=featured?'造型图集':'服装与形态';body.append(heading);
  const albums=document.createElement('div');albums.className='albums';
  for(const name of [...groups.keys(),'']){
    const items=groupItems.filter(x=>classification(x)[0]===name);
    if(!name&&!items.length)continue;
    const b=action('',()=>navigate('groups',JSON.stringify(name)),'album');
    const cover=items.find(x=>x.asset?.image && x.asset.exists);
    if(cover)b.innerHTML='<img src="'+esc(cover.asset.thumb)+'" alt="" loading="lazy">';
    const title=document.createElement('strong');title.textContent=name||'未归类';
    const count=document.createElement('small');count.textContent=items.length+' 份素材';b.append(title,count);albums.append(b);
  }
  body.append(albums);
}
// Keep form values on the select element. The visible picker and its options use the dashboard theme.
function syncPickers(){
  for(const select of document.querySelectorAll('select')){
    let box=select.nextElementSibling;
    if(!box?.classList.contains('picker')){
      box=document.createElement('details');box.className='picker';
      box.append(document.createElement('summary'),document.createElement('div'));select.after(box);
      box.addEventListener('keydown',e=>{if(e.key==='Escape' && box.open){e.preventDefault();e.stopPropagation();box.open=false;box.firstChild.focus()}});
    }
    const label=select.getAttribute('aria-label')||select.parentElement.firstChild.textContent.trim();
    box.hidden=select.disabled||select.classList.contains('hidden');
    const summary=box.firstChild;summary.textContent=select.selectedOptions[0]?.textContent||'请选择';
    summary.setAttribute('aria-label',label+'：'+summary.textContent);
    const menu=box.lastChild;menu.replaceChildren();
    for(const opt of select.options){
      menu.append(action(opt.textContent,()=>{select.value=opt.value;box.open=false;select.dispatchEvent(new Event('change'));syncPickers();summary.focus()},opt.selected?'active':''));
    }
  }
}
document.addEventListener('click',event=>{
  for(const picker of document.querySelectorAll('.picker[open]'))if(!picker.contains(event.target))picker.open=false;
});
function ask(title,message,value=null){
  const dialog=$('askDialog'),input=$('askInput');
  $('askTitle').textContent=title;$('askMessage').textContent=message;input.hidden=value===null;input.value=value||'';
  dialog.returnValue='';dialog.showModal();if(!input.hidden){input.focus();input.select()}
  return new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue==='ok'?(value===null?true:input.value):null),{once:true}));
}
