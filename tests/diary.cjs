// Run from the repository root with Node and Playwright installed. No live accounts.
const {chromium, webkit} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const start = '#start-workout-btn';
const home = '#nav-home';
const stub = `window.DODIK_SYNC_CONFIG={url:'https://test.supabase.co',publishableKey:'sb_publishable_test'};
window.supabase={createClient:()=>({auth:{
  onAuthStateChange(cb){window.authEvent=cb},
  async getSession(){return {data:{session:{user:{id:'A'}}}}}
}, from(){if(window.testDb)return window.testDb();throw Error('offline test')}})};`;
async function run(browser, name, test, account=false) {
  const ctx=await browser.newContext({serviceWorkers:'block', viewport:{width:375,height:667},isMobile:true});
  const errors=[];
  ctx.setDefaultTimeout(2800);
  await ctx.route('**/*', route=>{
    const file=new URL(route.request().url()).pathname.split('/').pop() || 'index.html';
    if(['index.html','workout-sync.js'].includes(file))return route.fulfill({path:path.join(root,file)});
    return route.fulfill({contentType:'text/javascript',body:account && file==='sync-config.js'?stub:''});
  });
  async function tab() {
    const p=await ctx.newPage();
    p.on('dialog',d=>d.accept());
    p.on('pageerror',err=>errors.push(err.message));
    await p.goto('https://fitness.test/');
    return p;
  }
  try {
    await test(await tab(),tab);
    assert.deepEqual(errors,[]);
    console.log('PASS',name);
  } catch(e) { console.error('FAIL',name,e.message.slice(0,240)); process.exitCode=1; }
  finally {await ctx.close()}
}
(async()=>{
  const engine = process.env.BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({executablePath:process.env.BROWSER_PATH || undefined,
    channel:engine === chromium ? process.env.CHROME_CHANNEL || undefined : undefined});
  try {
    await run(browser,'stale tab cannot overwrite a newer draft',async(a,tab)=>{
      await a.click(start);
      const b=await tab();await b.click(start);
      await a.fill('#rep-0','17');
      if(await b.isVisible('#rep-1'))await b.fill('#rep-1','6');
      await a.reload();await a.click(start);
      assert.equal(await a.inputValue('#rep-0'),'17');
    });
    await run(browser,'completed session cannot be resurrected by another tab',async(a,tab)=>{
      await a.click(start);
      const b=await tab();await b.click(start);
      await a.evaluate(()=>{for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      if(await b.isVisible('#rep-0'))await b.fill('#rep-0','15');
      await a.reload();
      assert.match(await a.textContent(start),/Начать/);
      assert.equal(await a.textContent('#home-total-workouts'),'1');
    });
    await run(browser,'cancel in old tab leaves the new workout alone',async(a,tab)=>{
      await a.click(start);
      const b=await tab();await b.click(start);
      await a.click('.cancel-link');await a.click(start);await a.fill('#rep-0','22');
      if(await b.isVisible('.cancel-link'))await b.click('.cancel-link');
      await a.reload();await a.click(start);
      assert.equal(await a.inputValue('#rep-0'),'22');
    });
    await run(browser,'account switch hides active session and preserves owner draft',async a=>{
      await a.click(start);await a.fill('#rep-0','16');
      await a.evaluate(()=>authEvent('SIGNED_IN',{user:{id:'B'}}));
      assert.ok(await a.isVisible('#view-home'),'previous account still on screen');
      assert.match(await a.textContent(start),/Начать/);
      await a.evaluate(()=>authEvent('SIGNED_IN',{user:{id:'A'}}));
      await a.click(start);assert.equal(await a.inputValue('#rep-0'),'16');
    },true);
    await run(browser,'invalid weight does not overwrite profile',async a=>{
      await a.evaluate(()=>{localStorage.setItem(BODY_WEIGHT_KEY,'70');window.prompt=()=>'72,4,5';editBodyWeight()});
      assert.equal(await a.evaluate(()=>getBodyWeight()),70);
    });
    await run(browser,'bad local row cannot hide healthy records',async a=>{
      await a.evaluate(()=>localStorage.setItem(STORAGE_KEY,JSON.stringify([null,{date:'30.12.2026, 12:00',exercises:[]}])));
      await a.reload();
      assert.equal(await a.textContent('#home-total-workouts'),'1');
      await a.click(start);assert.ok(await a.isVisible('#view-workout'));
    });
    await run(browser,'zero in the middle survives copy and AI export',async a=>{
      await a.click(start);await a.fill('#rep-1','0');await a.fill('#rep-2','7');
      await a.evaluate(()=>{for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      for (const result of await a.evaluate(()=>[formatWorkout(getHistory()[0]),buildAIReport()]))
        assert.match(result,/8, [0–], 7, 8/);
    });
    await run(browser,'no stale weight after correcting only completed set to zero',async a=>{
      await a.click(start);
      await a.evaluate(()=>{setExerciseWeight(75);for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      await a.click('#nav-history');await a.click('.history-tools button:last-child');
      await a.evaluate(()=>{const fields=document.querySelectorAll('#edit-fields fieldset:first-child input');[...fields].slice(1).forEach(f=>f.value='0')});
      await a.click('#edit-form button[type=submit]');await a.click(home);await a.click(start);
      assert.equal(await a.textContent('#exercise-weight'),'40 кг');
    });
    await run(browser,'sign out closes account history editor',async a=>{
      await a.click(start);await a.evaluate(()=>{for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      await a.click('#nav-history');await a.click('.history-tools button:last-child');
      await a.evaluate(()=>authEvent('SIGNED_OUT',null));
      assert.ok(!await a.isVisible('#edit-dialog'),'previous account editor still visible');
    },true);
    await run(browser,'history counter refreshed in the other tab',async(a,tab)=>{
      const b=await tab();await a.click(start);
      await a.evaluate(()=>{for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      await b.waitForFunction(()=>document.querySelector('#home-total-workouts').textContent==='1',null,{timeout:900});
    });
    await run(browser,'two older workouts in same minute import without losses or duplicates',async a=>{
      const old={date:'30.12.2026, 12:00',planTitle:'Тест'};
      const workouts=[4,5].map(n=>({...old,exercises:[{name:'Пресс',weight:0,totalSets:1,completedSets:1,repsList:[n]}]}));
      await a.click('#nav-history');
      for(let i=0;i<2;i++){
        await a.click('#view-history .top-header .tech-btn');
        await a.setInputFiles('#backup-file',{name:'copy.json',mimeType:'application/json',
          buffer:Buffer.from(JSON.stringify({version:1,format:'dodik-diary',workouts}))});
        await a.waitForFunction(()=>getHistory().length===2,null,{timeout:900});
        if(await a.isVisible('#backup-dialog'))await a.click('#backup-dialog form button');
        assert.equal(await a.evaluate(()=>getHistory().length),2);
      }
    });
    await run(browser,'short screens fit plan and progress in both themes',async a=>{
      for(const [width,height] of [[320,568],[375,667],[390,844]]){
        await a.setViewportSize({width,height});
        for(const theme of ['light','dark']){
          const overflow=await a.evaluate(theme=>{
            setTheme(theme);goHome();selectWorkoutPlan('w2');
            const excess=sel=>{const el=document.querySelector(sel);return el.scrollHeight-el.clientHeight};
            const list=excess('.plan-card');
            goProgress();
            return Math.max(list,excess('#view-progress .view-scrollable'));
          },theme);
          assert.ok(overflow<=1,theme+' '+width+'px needs '+overflow+'px of scrolling');
        }
      }
    });
    await run(browser,'finished workout with a leftover draft starts fresh on reload',async a=>{
      await a.click(start);
      const oldId=await a.evaluate(()=>{
        const key=draftKey(null,selectedPlanId), old=activeWorkoutId;
        for(let i=0;i<5;i++)nextExercise();
        const draft=localStorage.getItem(key);
        finishWorkout();
        // Simulate closing the page between the history write and draft removal.
        localStorage.setItem(key,draft);
        return old;
      });
      await a.reload();
      assert.match(await a.textContent(start),/Начать/);
      await a.click(start);
      assert.notEqual(await a.evaluate(()=>activeWorkoutId),oldId);
      assert.equal(await a.evaluate(()=>getHistory().length),1);
    });
    await run(browser,'an unrelated new workout does not prevent an edit',async(a,tab)=>{
      await a.evaluate(()=>{startWorkout();for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      const old=await a.evaluate(()=>getHistory()[0].id);
      await a.click('#nav-history');await a.click('.history-tools button:last-child');
      await a.locator('#edit-fields input').first().fill('52,5');
      const b=await tab();
      await b.evaluate(()=>{startWorkout();for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      await a.click('#edit-form button[type=submit]');
      assert.deepEqual(await a.evaluate(id=>getHistory().map(r=>[r.id===id,r.exercises[0].weight]),old),
        [[false,40],[true,52.5]]);
    });
    await run(browser,'editing the same workout in two tabs keeps the first save',async(a,tab)=>{
      await a.evaluate(()=>{startWorkout();for(let i=0;i<5;i++)nextExercise();finishWorkout()});
      const b=await tab();
      for(const page of [a,b]){
        await page.click('#nav-history');await page.click('.history-tools button:last-child');
        await page.locator('#edit-fields input').first().fill(page===a?'51':'53');
      }
      for(const page of [a,b])await page.click('#edit-form button[type=submit]');
      assert.equal(await b.evaluate(()=>getHistory()[0].exercises[0].weight),51);
      assert.ok(await b.isVisible('#edit-dialog'));
    });
    await run(browser,'a damaged record cannot make the full backup unusable',async a=>{
      const result=await a.evaluate(async()=>{
        startWorkout();for(let i=0;i<5;i++)nextExercise();finishWorkout();
        localStorage.setItem(STORAGE_KEY,JSON.stringify([...localHistory(),{date:'30.12.2026',exercises:[]}]));
        let file;
        URL.createObjectURL=blob=>{file=blob;return 'blob:test'};
        HTMLAnchorElement.prototype.click=()=>{};
        exportDiary();
        const data=JSON.parse(await file.text());
        localStorage.removeItem(STORAGE_KEY);
        await importDiary({files:[file]});
        return [data.workouts.length,getHistory().length,getHistory()[0]?.exercises[0].weight];
      });
      assert.deepEqual(result,[1,1,40]);
    });
    await run(browser,'weight buttons stay inside the backup and editor range',async a=>{
      await a.evaluate(()=>{startWorkout();setExerciseWeight(9999.99);changeExerciseWeight(2.5)});
      assert.equal(await a.textContent('#exercise-weight'),'9999.99 кг');
    });
    await run(browser,'late clipboard failure cannot reopen another account’s report',async a=>{
      await a.evaluate(async()=>{
        let fail;
        Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>new Promise((_,reject)=>{fail=reject})}});
        const operation=copyWorkoutText('private report');
        authEvent('SIGNED_OUT',null);
        fail(new Error('clipboard unavailable'));
        await operation;
      });
      assert.equal(await a.inputValue('#export-textarea'),'');
      assert.ok(!await a.isVisible('#export-modal'));
    },true);
    await run(browser,'a stale pull cannot undo a newer confirmed sync',async a=>{
      const count=await a.evaluate(async()=>{
        await dodikSync.sync();
        startWorkout();for(let i=0;i<5;i++)nextExercise();finishWorkout();
        const key=Object.keys(localStorage).find(k=>k.startsWith('dodik-sync-v1:queue:A:'));
        const row=JSON.parse(localStorage.getItem(key));
        let release;
        window.testDb=()=>({
          async upsert(){return {error:null}},
          select(){return this},eq(){return this},order(){return this},
          limit(){return new Promise(resolve=>{release=resolve})}
        });
        const pull=dodikSync.sync();
        await Promise.resolve();
        // Another tab received and acknowledged the queued workout first.
        localStorage.setItem('dodik-sync-v1:history:A',JSON.stringify([row]));
        localStorage.removeItem(key);
        release({data:[],error:null});
        await pull;
        return getHistory().length;
      });
      assert.equal(count,1);
    },true);
    await run(browser,'offline edits survive reload and only clear after acknowledgment',async a=>{
      // The page itself is served by our route fixture, with service workers blocked.
      // WebKit refuses to reload even a routed URL in browser-level offline mode.
      await a.addInitScript(()=>Object.defineProperty(navigator,'onLine',{value:false,configurable:true}));
      await a.evaluate(()=>Object.defineProperty(navigator,'onLine',{value:false,configurable:true}));
      await a.evaluate(()=>{startWorkout();for(let i=0;i<5;i++)nextExercise();finishWorkout();goHistory()});
      await a.click('.history-tools button:last-child');
      await a.locator('#edit-fields input').first().fill('47,5');
      await a.click('#edit-form button[type=submit]');
      await a.reload();
      const state=()=>a.evaluate(()=>[getHistory().length,getHistory()[0]?.exercises[0].weight,
        Object.keys(localStorage).filter(k=>k.startsWith('dodik-sync-v1:queue:A:')).length]);
      assert.deepEqual(await state(),[1,47.5,2]);
      await a.evaluate(()=>Object.defineProperty(navigator,'onLine',{value:true,configurable:true}));
      await a.evaluate(async()=>{
        await dodikSync.sync();
        let data=[];
        window.testDb=()=>({
          async upsert(rows){data=rows;return {error:null}},
          select(){return this},eq(){return this},order(){return this},limit(){return {data,error:null}}
        });
        await dodikSync.sync();
      });
      assert.deepEqual(await state(),[1,47.5,0]);
    },true);
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
