// This boundary accepts only an explicit search phrase. It never reads chat or profile data.
const tavily='https://api.tavily.com/search';
const limit=1024*1024;
function request({provider='searx',endpoint,query,key}) {
    if(typeof query!=='string'||!query.trim()||query.length>300||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(query))
        throw Error('请手填 1 至 300 字单行联网检索词。');
    query=query.trim();
    if(provider==='tavily') {
        if(endpoint && endpoint!==tavily)throw Error('Tavily 仅允许官方搜索地址。');
        if(typeof key!=='string'||!/^[-A-Za-z0-9_.]{8,512}$/u.test(key))throw Error('请填写本次 Tavily 搜索密钥。');
        const body=JSON.stringify({query,max_results:8,search_depth:'basic',include_answer:false,include_raw_content:false});
        return {url:tavily,query,options:{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body}};
    }
    if(provider!=='searx'||key)throw Error('自选服务不支持携带密钥。');
    let url;
    if(typeof endpoint==='string'&&/^https:\/\/[^\s\\?#@]+$/iu.test(endpoint)&&endpoint.length<=500) {
        try {url=new URL(endpoint);} catch {}
    }
    if(!url||!url.hostname||url.username||url.password)throw Error('请填写不含账号、参数或片段的 HTTPS 检索地址。');
    url.searchParams.set('q',query);
    url.searchParams.set('format','json');
    return {url:url.href,query,options:{method:'GET'}};
}
async function readResults(response,secret) {
    if(!response.ok||response.redirected)throw Error('搜索服务拒绝请求或发生跳转，请核对地址、密钥与额度。');
    if(!response.body||!response.headers.get('content-type')?.toLowerCase().includes('application/json'))
        throw Error('服务未返回 JSON，请检查是否支持 JSON 搜索。');
    const reader=response.body.getReader(), decoder=new TextDecoder();
    let total=0,raw='';
    for(;;) {
        const {done,value}=await reader.read();
        if(done)break;
        total+=value.byteLength;
        if(total>limit) {
            await reader.cancel();
            throw Error('搜索响应超过 1 MiB，请缩小检索范围。');
        }
        raw+=decoder.decode(value,{stream:true});
    }
    let data;
    try {data=JSON.parse(raw+decoder.decode());} catch {}
    if(!Array.isArray(data?.results))throw Error('搜索结果格式不兼容，需要 results 数组。');
    if(secret && JSON.stringify(data.results).includes(secret))throw Error('搜索结果含敏感数据，已丢弃。');
    const rows=[];
    for(const row of data.results) {
        if(rows.length===8)break;
        if(typeof row?.content!=='string'||!row.content.trim()||typeof row.url!=='string')continue;
        let url;
        try {url=new URL(row.url);}catch {continue;}
        if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>1000)continue;
        const title=typeof row.title==='string'&&row.title.trim()?row.title.trim().slice(0,150):'网页摘要';
        rows.push({title,url:url.href,text:row.content.trim()});
    }
    return {rows,omitted:data.results.length-rows.length};
}
export function bindResearch({assertActive,signal,confirm,transport=globalThis.fetch}) {
    return async (params,{signal:caller,assertActive:check}={})=>{
        const {url,query,options}=request(params);
        const controller=new AbortController(), abort=()=>controller.abort();
        const signals=[...new Set([caller,signal].filter(Boolean))];
        const guard=()=>{
            if(signals.some(s=>s.aborted))throw Error('页面已关闭，取消搜索。');
            assertActive();check?.();
        };
        guard();
        for(const s of signals)s.addEventListener('abort',abort,{once:true});
        let timer;
        try {
            const ok=await confirm({
                title:'仅批准这一次联网检索？',
                description:'请核对目标与检索词。不会附带聊天、草稿、本地命中、Cookie 或来源页面地址。搜索服务可以记录检索词。',
                preview:options.method+' '+url+'\n检索词 '+query+'\n'+(options.body?
                    '携带本次手填 Tavily 密钥（已隐藏），仅请求摘要，不生成回答。\n'+options.body:'无密钥，要求返回 JSON。'),
                accept:'仅搜索这一次',signal:controller.signal,
            });
            if(ok!==true)return null;
            guard();
            timer=setTimeout(abort,20000);
            let result;
            try {
                const response=await transport(url,{...options,mode:'cors',cache:'no-store',redirect:'error',
                    credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
                result=await readResults(response,options.headers?.Authorization.slice(7));
            } catch(error) {
                guard();
                if(controller.signal.aborted)throw Error('搜索已超时。');
                if(error instanceof TypeError)throw Error('无法连接检索服务，请检查网络、跨域设置或重定向。');
                if(!/^搜索|^服务/u.test(error?.message))throw Error('搜索失败，请核对服务。');
                throw error;
            }
            guard();
            if(controller.signal.aborted)throw Error('搜索已超时。');
            return result;
        } finally {
            clearTimeout(timer);
            for(const s of signals)s.removeEventListener('abort',abort);
        }
    };
}
