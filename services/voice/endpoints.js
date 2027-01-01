export function endpoint(value='http://127.0.0.1:9883') {
 const url=new URL(value); if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password)throw Error('语音地址必须是本机 localhost 或 127.0.0.1');
 return url.origin;
}
export function mimoEndpoint(config){
 if(!config.remote)return endpoint(config.url);
 const url=new URL(config.url);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('远程 DXL1 地址须为 HTTPS 域名，不包含路径或凭据');
 if(!config.remoteKey?.trim())throw Error('请填写电脑生成的远程访问密钥');return url.origin;
}
export function remoteHeaders(config){return config.remote?{Authorization:'Bearer '+config.remoteKey.trim()}:{};}
