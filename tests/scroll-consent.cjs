const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { mockExtension, loadScripts } = require('./harness.cjs');
const scripts=['rules.js','store.js','adapter.js','pages.js','content.js'];
const html=n=>`<main><table class="chartlist"><tbody>${Array.from({length:50},(_,i)=>`<tr class="chartlist-row"><td style="height:32px">Artist ${(n-1)*50+i+1}</td></tr>`).join('')}</tbody></table><nav class="pagination">${n<14?`<a class="pagination-next" href="?page=${n+1}">Next</a>`:''}</nav></main>`;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,args:['--no-sandbox']});
 try {
  const page=await browser.newPage(),calls=[];
  await page.route('https://www.last.fm/**',route=>{
   const n=Number(new URL(route.request().url()).searchParams.get('page')||1);calls.push(n);
   return route.fulfill({contentType:'text/html',body:html(n)});
  });
  await page.goto('https://www.last.fm/user/DCCXX/library/artists');
  await page.evaluate(()=>{
   window.IntersectionObserver=class{constructor(callback){window.bottom=()=>callback([{isIntersecting:true}]);}observe(){}disconnect(){}};
   let t=Date.now();Date.now=()=>t+=10000;
  });
  const worker=await mockExtension(page,{settings:{username:'DCCXX',infiniteScroll:true},legacyScan:{page:93}});
  await loadScripts(page,scripts);
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const pause=page.getByRole('button',{name:'Pause loading',exact:true});
  const resume=page.getByRole('button',{name:'Resume loading',exact:true});
  await pause.waitFor();
  assert.equal(await page.locator('.lfm-scroll-status').getAttribute('data-state'),'ready');
  // Continuous auto-scroll loads past the former 10-page checkpoint without prompting.
  for(let n=2;n<=12;n++) {
   await page.evaluate(()=>bottom());
   await page.waitForFunction(n=>document.querySelectorAll('tr.chartlist-row').length===n*50&&document.querySelector('.lfm-scroll-status').dataset.state==='ready',n);
  }
  assert.deepEqual(calls,Array.from({length:12},(_,i)=>i+1),'continuous auto-scroll crosses 10+ pages without stopping to prompt');
  // Pause stops auto-loading and restores native pagination.
  await pause.click();
  await resume.waitFor();
  assert.equal(await page.locator('nav.pagination').evaluate(n=>n.hidden),false);
  await page.evaluate(()=>bottom());await settle();
  assert.equal(calls.length,12,'paused scrolling does not fetch on bottom intersection');
  // Resume loads the next page and re-enables continuous auto-scroll.
  await resume.click();
  await page.waitForFunction(()=>document.querySelectorAll('tr.chartlist-row').length===13*50&&document.querySelector('.lfm-scroll-status').dataset.state==='ready');
  await page.evaluate(()=>bottom());
  await page.waitForFunction(()=>document.querySelectorAll('tr.chartlist-row').length===14*50&&!document.querySelector('.lfm-scroll-status'));
  assert.deepEqual(worker.data.settings,{username:'DCCXX',infiniteScroll:true},'choices do not change global settings');
  assert.deepEqual(worker.data.legacyScan,{page:93});
  await page.close();
  // Real IntersectionObserver look-ahead loads automatically as user scrolls near the bottom.
  const ahead=await browser.newPage({viewport:{width:1000,height:800}}),aheadCalls=[];
  await ahead.route('https://www.last.fm/**',r=>{
   const n=Number(new URL(r.request().url()).searchParams.get('page')||1);aheadCalls.push(n);
   return r.fulfill({contentType:'text/html',body:html(n)});
  });
  await ahead.goto('https://www.last.fm/user/DCCXX/library/artists');
  await ahead.evaluate(()=>{let t=Date.now();Date.now=()=>t+=10000;});
  await mockExtension(ahead,{settings:{username:'DCCXX',infiniteScroll:true}});await loadScripts(ahead,scripts);
  await ahead.locator('.lfm-scroll-status').scrollIntoViewIfNeeded();
  await ahead.waitForFunction(()=>document.querySelectorAll('tr.chartlist-row').length>=100,null,{timeout:3000});
  assert.ok(aheadCalls.includes(2),'scrolling near the bottom auto-loads without a prompt');
  await ahead.close();
  console.log('PASS: continuous auto-scroll crosses 10+ pages without prompting, pause/resume works cleanly, look-ahead auto-loads');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
