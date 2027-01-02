import { batchMaterials } from './batch-materials.js';

const labels={world:'本聊天绑定书','world-persona':'人设绑定书','world-global':'全局已启用书'};
const searchText=text=>text.normalize('NFKC').trim().toLowerCase();

// This filter only touches controls the app has already rendered. It never
// opens a book, commits a selection or dispatches a synthetic change.
export function mountBookSearch(control) {
    const select = Array.isArray(control) ? null : control;
    const items = select ? Array.from(select.options).filter(o => o.value) : control;
    if (items.length <= 8) return;
    const first = select || items[0], doc = first.ownerDocument;
    const wrap = doc.createElement('label'), label = doc.createElement('span'), input = doc.createElement('input');
    wrap.className = 'field stretch';
    input.type = 'search';
    input.placeholder = '输入书名查找';
    input.setAttribute('aria-label', '查找书名');
    input.dataset.testid = first.dataset.testid.replace(/book(?:-select|-open-0)?$/, 'book-search');
    wrap.append(label, input);
    (first.closest('label') || first).before(wrap);
    const normalize = value => value.normalize('NFKC').toLowerCase().trim();
    const names = items.map(item => normalize(item.textContent));
    function filter() {
        const word = normalize(input.value);
        let count = 0;
        for (let i = 0; i < items.length; i++) {
            const match = names[i].includes(word);
            if (match) count++;
            items[i].hidden = !match;
        }
        label.textContent = word ? '书名匹配 ' + count + ' / ' + items.length + ' 本' : '查找书名';
    }
    input.oninput = filter;
    filter();
}

function snapshot(kind,{id,title,source,text,binding}) {
    if (![id,title,source,text].every(s=>typeof s==='string'&&s.trim())) throw Error('世界书条目异常，请重新读取。');
    const row={kind,id,title,source,text};
    if(kind==='world-persona') {
        if(typeof binding!=='string'||!binding)throw Error('无法核实人设绑定，请重新选择。');
        row.binding=binding;
    }
    return row;
}

// Private to this editor instance. Neither the directory nor rows enter saved data.
export function sourcePicker(host,ui,invalidate=()=>{}) {
    const {el,button,note,row,input,fresh,draw,page}=ui;
    const picked=new Map();
    let limit=30;
    let books=[], rows=[], kind='', currentBook, query='', bookQuery='', version=0, opened=false, reviewing=false;
    function reset(){
        picked.clear();version++;books=[];rows=[];currentBook=null;kind=query=bookQuery='';opened=reviewing=false;
    }
    function capture(local) {
        if(!picked.size)return local;
        const saved=[...picked.values()], stamp=version;
        const text=saved.map(item=>'《'+item.title+'》\n'+item.text).join('\n');
        if(text.length>80000)throw Error('所选世界书条目已超过模型请求上限，请减少勾选。');
        const assertActive=()=>{
            local?.assertActive?.();
            if(version!==stamp)throw Error('世界书选择已变化，请重新生成。');
        };
        async function verify(guard=()=>{}) {
            assertActive();guard();
            await local?.verify?.();
            assertActive();guard();
            // Check persona last in case the active user changed during other reads.
            for(const key of ['world','world-global','world-persona']) {
                const group=saved.filter(item=>item.kind===key);
                if(!group.length)continue;
                const current=await host.listSources(key,group.map(item=>item.id));
                assertActive();guard();
                for(const item of group) {
                    const matches=current.filter(v=>v.id===item.id);
                    if(matches.length!==1||JSON.stringify(snapshot(key,matches[0]))!==JSON.stringify(item))
                        throw Error('世界书条目或绑定已变化，请移除后重新选择。');
                }
            }
        }
        const bookEntries=saved.map(({source,title,text})=>({source,title,text}));
        return {bookText:text,bookEntries,assertActive,verify};
    }
    function render(parent) {
        if(!host?.listSourceBooks||!host.listSources)return;
        const box=el(parent,'details','','stack','books');
        box.open=opened;
        box.ontoggle=()=>{if(page.contains(box))opened=box.open;};
        const chosen=[...picked.values()];
        const length=chosen.reduce((n,item)=>n+item.text.length,0);
        el(box,'summary','本次世界书 · 已选 '+picked.size+' 条'+(length?' · 正文 '+length+' 字符':''));
        note(box,'选书后勾选条目，可跨书选择。请求时会附上所选条目的完整正文，勾选不会保存到档案。');
        const bar=row(box);
        function change(){
            if(!picked.size)reviewing=false;
            version++;opened=true;invalidate();draw();
        }
        async function load(key,book,choices,check){
            check();
            const entries=await host.listSources(key,undefined,book.key);
            check();
            const next=entries.map(item=>snapshot(key,item));
            if(new Set(next.map(r=>r.id)).size!==next.length)throw Error('世界书编号重复，请检查原件。');
            if(key!==kind)bookQuery='';
            if(key!==kind || currentBook?.key!==book.key){query='';limit=30;}
            books=choices;kind=key;rows=next;currentBook=book;opened=true;draw();
        }
        for(const [key,label] of Object.entries(labels))button(bar,'load-'+key,label,async()=>{
            const check=fresh(), found=await host.listSourceBooks(key);
            check();
            if(found.length===1)return load(key,found[0],found,check);
            books=found;kind=key;rows=[];currentBook=null;query=bookQuery='';opened=true;draw();
        });
        if(picked.size){
            button(bar,'books-clear','清空勾选',()=>{picked.clear();change();});
            const review=el(box,'details','','','books-review');
            review.open=reviewing;
            review.ontoggle=()=>{if(page.contains(review))reviewing=review.open;};
            el(review,'summary','核对或移除已选条目 · '+picked.size+' 条');
            const selected=row(review);
            for(const [i,item] of chosen.entries())
                button(selected,'book-remove-'+i,'移除 · '+item.source+' · '+item.title,()=>{picked.delete(item.id);change();});
            if(length>80000)note(box,'所选正文已超过 80000 字符，请先减少勾选。');
        }
        if(!kind)return;
        note(box,labels[kind]+' · '+(books.length?books.length+' 本':'暂无可选世界书'));
        if(books.length>1) {
            let filter;
            if(books.length>8)filter=input(box,'book-search','查找书名',bookQuery,v=>{bookQuery=v;showBooks(v);});
            const list=row(box);
            function showBooks(term){
                list.replaceChildren();
                books.forEach((book,i)=>{
                    if(searchText(book.name).includes(searchText(term)))
                        button(list,'book-open-'+i,book.name,()=>load(kind,book,books,fresh()));
                });
                if(!list.children.length)note(list,'没有匹配的书名。');
            }
            showBooks(filter?.value??'');
        }
        if(!currentBook)return;
        const heading=row(box);
        const count=el(heading,'span','','muted','book-count');
        button(heading,'book-refresh','重新读取本书',()=>load(kind,currentBook,books,fresh()));
        // Never silently substitute a changed item or a newly bound persona.
        const stale=rows.filter(item=>{
            const saved=picked.get(item.id);
            return saved?.kind===kind && JSON.stringify(item)!==JSON.stringify(saved);
        });
        if(stale.length){
            note(box,'已选内容或绑定有变化，请取消后核对再选。');
            button(heading,'book-unpick-changed','取消已变更的 '+stale.length+' 条',()=>{
                fresh()();
                for(const item of stale)picked.delete(item.id);
                change();
            });
        }
        let list;
        input(box,'book-filter','搜索标题和正文',query,v=>{query=v;limit=30;fill();});
        list=el(box,'div','','stack');
        function fill() {
            list.replaceChildren();
            const term=searchText(query);
            const matches=[];
            for(const [i,item] of rows.entries())
                if(!term || searchText(item.title+' '+item.text).includes(term))matches.push(i);
            const selected=matches.filter(i=>picked.has(rows[i].id));
            const group=term?'匹配':'本书';
            count.textContent=currentBook.name+' · '+group+' '+matches.length+' 条 · 其中已选 '+selected.length+' 条';
            if(!matches.length){note(list,term?'没有匹配的条目。':'本书暂无可选条目。');return;}
            const tools=row(list);
            if(selected.length<matches.length)button(tools,'book-all','全选'+group+' '+matches.length+' 条'+
                (matches.length>limit?'（含未展开）':''),()=>{
                fresh()();
                for(const i of matches){
                    const item=rows[i];
                    if(!picked.has(item.id))picked.set(item.id,item);
                }
                change();
            });
            if(selected.length)button(tools,'book-unpick','取消'+group+'已选 '+selected.length+' 条',()=>{
                fresh()();
                for(const i of selected)picked.delete(rows[i].id);
                change();
            });
            for(const i of matches.slice(0,limit)){
                const item=rows[i];
                const wrap=el(list,'label','','check');
                const tick=el(wrap,'input','','','book-pick-'+i);
                tick.type='checkbox';tick.checked=picked.has(item.id);
                el(wrap,'span',item.title+' · '+item.text.slice(0,100)+(item.text.length>100?'…':''));
                if(item.text.length>100){
                    const preview=el(list,'details','','','book-preview-'+i);
                    el(preview,'summary','查看原文 · '+item.text.length+' 字符');
                    let loaded=false;
                    preview.ontoggle=()=>{
                        if(!preview.open || loaded || !page.contains(preview))return;
                        loaded=true;
                        el(preview,'p',item.text).style.whiteSpace='pre-wrap';
                    };
                }
                tick.onchange=()=>{
                    if(!page.contains(tick))return;
                    try { fresh()(); } catch { return; }
                    if(tick.checked)picked.set(item.id,item);
                    else picked.delete(item.id);
                    change();
                };
            }
            if(matches.length>limit)button(list,'books-more','显示更多 · 还有 '+(matches.length-limit)+' 条',()=>{limit+=30;fill();});
        }
        fill();
    }
    const materials=({signal,floor},changed)=>batchMaterials({host,signal,floor},ui,changed);
    return {reset,render,capture,materials,get open(){return opened;}};
}
