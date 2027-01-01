import {render} from './model.js';

export function selectQuotes(items, budget = 4000, included) {
    let text = '';
    const skipped = [];
    for(const source of items) {
        const next = (text ? '\n' : '') + '《' + source.title + '》' + source.text;
        if (next.length + text.length > budget) skipped.push(source.title);
        else {
            text += next;
            included?.push({title:source.title,text:source.text});
        }
    }
    return { text, skipped };
}

function snippet(row, word) {
    const position=row.text.toLowerCase().indexOf(word);
    if(position<0&&!row.title.toLowerCase().includes(word)) return null;
    const start=Math.max(0,position-250);
    const part=row.text.slice(start,start+900);
    return {title:row.title,text:(start?'…':'')+part+(start+part.length<row.text.length?'…':'')};
}

export function researchBox(options, ui, take) {
    const {host,signal,references,floor,value}=options;
    const {el,body,note,button,input,section,ask,draw,prefs,fresh}=ui;
    let scope='local', source='library', provider='searx', endpoint='', local='', web='', budget='4000';
    let hits=null, opened=false;
    function reset() {
        hits=null;opened=false;scope='local';source='library';local='';web='';endpoint='';provider='searx';budget='4000';
    }
    async function localRows(check) {
        const word=local.trim().toLowerCase();
        let selection,rows;
        if(source==='pick') {
            selection=await references.pick({floor,signal});
            if(!selection)return null;
            await selection.verify();selection.assertActive();check();
            rows=selection.items;
        } else if(source==='chat') {
            const read=()=>host.recent(40,floor?.index);
            const messages=read();
            const verify=()=>{
                if(JSON.stringify(read())!==JSON.stringify(messages))throw Error('近期发言已变化，请重新检索。');
            };
            selection={verify,assertActive:verify};
            rows=messages.map((m,i)=>({title:'近期发言 '+(i+1)+' · '+m.name,text:m.text}));
        } else if(source==='library') {
            const snap=options.preferences?.read()?.version;
            const verify=()=>{
                if(snap!==options.preferences?.read()?.version)throw Error('收纳资料已变化，请重新检索。');
            };
            selection={verify,assertActive:verify};
            rows=(prefs().library??[]).map(({doc})=>({title:'收纳 · '+doc.name,text:render(doc)}));
        } else {
            const read=()=>value.panels.filter(p=>p.current).map(p=>({title:'生效 · '+p.current.name,text:render(p.current)}));
            rows=read();
            const verify=()=>{if(JSON.stringify(read())!==JSON.stringify(rows))throw Error('面板已变化，请重新检索。');};
            selection={verify,assertActive:verify};
        }
        const matched=rows.map(row=>snippet(row,word)).filter(Boolean);
        return {rows:matched.slice(0,40),extra:Math.max(0,matched.length-40),selection};
    }
    function renderBox(parent) {
        const box=el(parent,'details','','panel');box.open=opened;
        box.ontoggle=()=>{if(parent.contains(box))opened=box.open;};
        el(box,'summary','资料检索 · '+({local:'本地',web:'联网',both:'混合'})[scope]);
        let results;
        function clear() {hits=null;results.replaceChildren();}
        function redraw(){hits=null;opened=true;draw();}
        input(box,'scope','检索范围',scope,v=>{scope=v;redraw();},
            {local:'仅本地',...(host?.research?{web:'仅联网',both:'本地与联网'}:{})});
        if(!host?.research)note(box,'当前未提供联网检索权限。');
        if(scope!=='web') {
            input(box,'local-source','本地来源',source,v=>{source=v;clear();},{
                library:'当前聊天收纳库',live:'当前生效面板',...(host?.recent?{chat:'近期 40 条发言'}:{}),
                ...(references?.pick?{pick:'本次手选应用资料'}:{}),
            });
            input(box,'local-word','本地关键词（可留空）',local,v=>{local=v;clear();}).maxLength=300;
            note(box,'本地命中每条展示至多 900 字，省略处以 … 标出。');
        }
        let secret;
        if(scope!=='local') {
            input(box,'provider','检索服务',provider,v=>{provider=v;redraw();},
                {searx:'自选 SearXNG 兼容服务',tavily:'Tavily Search'});
            if(provider==='searx') {
                input(box,'endpoint','HTTPS 搜索地址（不含参数或密钥）',endpoint,v=>{endpoint=v;clear();}).placeholder='https://search.example.org/search';
            } else {
                note(box,'仅发送至 https://api.tavily.com/search。密钥只用于本次搜索，取消也需重填。');
                secret=input(box,'secret','本次 Tavily 密钥','',()=>{});
                secret.type='password';secret.autocomplete='off';
            }
            input(box,'web-word','单独填写联网检索词',web,v=>{web=v;clear();}).maxLength=300;
            note(box,'仅在本次确认后联网。搜索不调用模型，勿填写私人资料。网页摘要未经核实。');
        }
        button(box,'research',scope==='local'?'查找本地资料':'预览并申请本次联网',async()=>{
            const check=fresh();
            clear();
            const key=secret?.value;
            if(secret)secret.value='';
            if(scope!=='local'&&!web.trim())throw Error('请手填联网检索词，不会自动发送本地关键词。');
            const localHits=scope==='web'?{rows:[],extra:0}:await localRows(check);
            if(!localHits)return;
            check();
            let remote=null;
            if(scope!=='local') {
                const params=provider==='tavily'?{provider,query:web,key}:{provider,query:web,endpoint};
                note(results,'正在等待授权或搜索结果…');
                try {remote=await host.research(params,{signal,assertActive:check});}
                finally {results.replaceChildren();}
                check();
                if(!remote) {
                    if(scope==='web')return;
                    note(results,'联网已取消，仅展示本地命中。');
                }
            }
            await localHits.selection?.verify();check();
            hits={localHits,remote,chosen:new Set()};
            show();
        });
        results=section(box,'stack');
        function show() {
            const {localHits,remote,chosen}=hits;
            const all=[...localHits.rows,...(remote?.rows??[]).map(r=>({
                title:'网页 · '+r.title+' · '+r.url,text:r.text,
            }))];
            const report=section(results,'stack');
            note(report,'本地 '+localHits.rows.length+' 条，超出 40 条省略 '+localHits.extra+
                ' 条。联网 '+(remote?.rows.length??0)+' 条，超限或缺少有效摘要与网址省略 '+(remote?.omitted??0)+' 条。');
            if(all.length) {
                const summary=note(report,'');
                const plan=()=>{
                    const limit=Number(budget);
                    if(!Number.isInteger(limit)||limit<1||limit>4000){summary.textContent='引文预算请填 1 至 4000 的整数。';return;}
                    const selected=all.filter((_,i)=>chosen.has(i));
                    const included=[];
                    const result=selectQuotes(selected,limit,included);
                    summary.textContent='选中 '+selected.length+' 条 · 纳入 '+(selected.length-result.skipped.length)+' 条 · '+
                        result.text.length+' / '+limit+' 字'+(result.skipped.length?' · 超出预算未纳入 '+result.skipped.join('、'):'');
                    return {...result,included};
                };
                input(report,'budget','引文字符预算（含标题、网址）',budget,v=>{budget=v;plan();});
                all.forEach((row,i)=>{
                    const card=section(report,'panel');
                    input(card,'include-'+i,row.title,chosen.has(i)?'yes':'no',v=>{
                        if(v==='yes')chosen.add(i);else chosen.delete(i);
                        plan();
                    },{no:'不引用',yes:'引用此条'});
                    body(card,row.text);
                });
                plan();
                button(report,'use-hits','核对并替换本次依据',async()=>{
                    const result=plan();
                    if(!result?.text)throw Error('请选取至少一条预算内的资料。');
                    const check=fresh();
                    const guard=[...chosen].some(i=>i<localHits.rows.length)?localHits.selection:null;
                    await guard?.verify();check();
                    if(!await ask('预览实际引文',result.text,'采用引文',false,summary.textContent))return;
                    await guard?.verify();guard?.assertActive();check();
                    hits=null;opened=false;
                    take(result.text,guard,result.included);
                });
            }
        }
        if(hits)show();
    }
    return {renderBox,reset};
}
