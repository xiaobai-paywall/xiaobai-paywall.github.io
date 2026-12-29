import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const source=readFileSync(new URL('./assets/scan.js',import.meta.url),'utf8');
const block=source.split('// BEGIN APP_ICON_LOADER')[1].split('// END APP_ICON_LOADER')[0];
function fixture(){
 const handlers={},timers=new Map(),probes=[];let id=0;
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 class Image{constructor(){probes.push(this);}}
 const env={esc,Image,Map,Promise,setTimeout:(fn,delay)=>{timers.set(++id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id),document:{addEventListener:(type,handler,capture)=>{assert.equal(capture,true);handlers[type]=handler;}}};
 vm.createContext(env);vm.runInContext(block+'\nthis.html=iconHtml; this.fallback=iconFallback; this.warmer=createIconWarmer; this.urls=iconUrls;',env);
 const run=delay=>{const timer=[...timers].find(([,t])=>t.delay===delay);assert.ok(timer,`timer ${delay}`);timers.delete(timer[0]);timer[1].fn();};
 const image=(url='https://is1-ssl.mzstatic.com/app/100x100bb.jpg')=>({tagName:'IMG',src:url,title:'Example',isConnected:true,dataset:{scIcon:url,iconName:'Example'},hasAttribute:k=>k==='data-sc-icon',style:{removed:[],removeProperty(k){this.removed.push(k);}}});
 return {env,handlers,timers,probes,run,image};
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();};

test('小图标立即加载并保留原始URL和缓存键，长列表仍可按需加载',()=>{
 const {env}=fixture(),r={name:'Example',icon:'https://is1-ssl.mzstatic.com/icon.jpg'};
 const html=env.html(r,{size:22,priority:'high'});
 assert.match(html,/loading="eager"/);assert.match(html,/fetchpriority="high"/);
 assert.match(html,/width="22" height="22"/);assert.match(html,/src="https:\/\/is1-ssl.mzstatic.com\/icon.jpg"/);
 assert.doesNotMatch(html,/\?t=|cacheBust|crossorigin=/);
 assert.match(env.html(r,{lazy:true,size:40}),/loading="lazy"/);
});
test('加载中就有本地占位，缺地址不请求当前页面，名称按属性转义',()=>{
 const {env}=fixture();const html=env.html({name:'<App "&',icon:''});
 assert.match(html,/src="data:image\/svg\+xml,/);assert.match(html,/background-image:/);
 assert.match(html,/alt="&lt;App &quot;&amp;"/);
 assert.doesNotMatch(env.html({name:'X',icon:'javascript:alert(1)'}),/src="javascript:/);
});
test('失败立即显示占位，后台重试成功后恢复真实图片',async()=>{
 const {handlers,probes,run,image}=fixture(),img=image(),url=img.src;
 handlers.error({target:img});assert.match(img.src,/^data:image\/svg\+xml,/);assert.match(img.title,/暂未加载/);
 run(500);assert.equal(probes.length,1);assert.equal(probes[0].src,url);
 probes[0].onload();await flush();assert.equal(img.src,url);
 handlers.load({target:img});assert.equal(img.dataset.iconState,'loaded');assert.equal(img.title,'Example');
 assert.deepEqual(img.style.removed,['background-image']);
});
test('同一个图标多处失败共享一次重试，不串行等待其他App',async()=>{
 const {handlers,probes,run,image}=fixture(),a=image(),b=image(),c=image('https://other.example/icon.jpg');
 handlers.error({target:a});handlers.error({target:b});handlers.error({target:c});
 run(500);run(500);assert.equal(probes.length,2);
 probes[0].onload();await flush();assert.equal(a.src,a.dataset.scIcon);assert.equal(b.src,b.dataset.scIcon);
 assert.match(c.src,/^data:/);
});
test('重试失败或超时不无限重试，不留空白',async()=>{
 const {handlers,probes,timers,run,image}=fixture(),img=image();handlers.error({target:img});run(500);run(8000);await flush();
 assert.match(img.src,/^data:/);assert.equal(probes[0].src,'');
 img.src=img.dataset.scIcon;handlers.error({target:img});assert.match(img.src,/^data:/);
 assert.equal([...timers.values()].filter(t=>t.delay===500).length,0);
});
test('旧页面移除后重试结果不写入旧节点，其他图库图片不受影响',async()=>{
 const {handlers,run,probes,image}=fixture(),img=image();handlers.error({target:img});img.isConnected=false;run(500);probes[0].onload();await flush();assert.match(img.src,/^data:/);
 const other={...image(),hasAttribute:()=>false};handlers.error({target:other});assert.equal(other.src,other.dataset.scIcon);
});
test('无需进入页面，收集两个平台、未打开国家和各弹窗的全部图标并去重',()=>{
 const {env}=fixture(),a={icon:'https://example.com/a'},b={icon:'https://example.com/b'},c={icon:'https://example.com/c'},d={icon:'https://example.com/d'};
 const urls=env.urls([{items:[a],overseas:[b],app_info:{foreign:c},fresh_overall:[a],potential_abroad:[b],removed:[d]},{items:[c,d]}]);
 assert.deepEqual([...urls],[a.icon,b.icon,d.icon,c.icon]);
});
test('后台主动加载全部URL，最多4路低优先级，不等待页面或可见性事件',()=>{
 const {env,probes,run}=fixture(),warm=env.warmer();
 warm.enqueue(Array.from({length:8},(_,i)=>'https://example.com/'+i));run(200);
 assert.equal(probes.length,4);assert.equal(warm.stats().active,4);assert.ok(probes.every(x=>x.fetchPriority==='low'));
 probes[0].onload();run(25);assert.equal(probes.length,5);assert.equal(warm.stats().active,4);
});
test('切换平台优先排队新平台，已加载和已在途的图标不重复拉取',()=>{
 const {env,probes,run}=fixture(),warm=env.warmer(1);
 warm.enqueue(['https://example.com/a','https://example.com/b','https://example.com/c']);run(200);
 warm.enqueue(['https://example.com/c','https://example.com/a','https://example.com/b']);
 probes[0].onload();run(25);assert.equal(probes[1].src,'https://example.com/c');
 warm.enqueue(['https://example.com/a']);probes[1].onload();run(25);assert.equal(probes[2].src,'https://example.com/b');assert.equal(warm.stats().loaded,2);
});
test('前台已加载的图标跳过后台请求；后台超时最多重试一次并继续队列',()=>{
 const {env,probes,run}=fixture(),warm=env.warmer(1);
 warm.markLoaded('https://example.com/a');warm.enqueue(['https://example.com/a','https://example.com/b','https://example.com/c']);run(200);
 assert.equal(probes[0].src,'https://example.com/b');run(8000);run(25);assert.equal(probes[1].src,'https://example.com/c');
 probes[1].onload();run(1000);run(25);assert.equal(probes[2].src,'https://example.com/b');
 probes[2].onerror();run(25);assert.equal(warm.stats().active,0);assert.equal(warm.stats().queued,0);
});
