// Kör med Node och Playwright. Alla förfrågningar fångas upp lokalt.
// Testdubbeln simulerar snapshot-ordning, inte Firestores regler eller fakturering.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const origin = 'https://ontrack.test/';
const sdk = `
export const initializeApp = () => ({});
export const getFirestore = () => ({path:''});
export const initializeFirestore = (app,settings) => {
    mock.settings = settings;
    return getFirestore();
};
export const getAuth = () => window.mock.auth;
export const getFunctions = () => ({});
export const initializeAppCheck = () => {};
export class ReCaptchaV3Provider {}
export class GoogleAuthProvider {}
export const signInWithPopup = () => { throw Error('Oväntad inloggning'); };
export const httpsCallable = () => ({});
export const signInAnonymously = async auth => {
    mock.signIns++;
    auth.currentUser = {uid: mock.uid, isAnonymous: true};
    mock.authEvents.forEach(f => f(auth.currentUser));
    return {user: auth.currentUser};
};
export function onAuthStateChanged(auth, fn) {
    mock.authEvents.add(fn);
    queueMicrotask(() => fn(auth.currentUser));
    return () => mock.authEvents.delete(fn);
}
export const collection = (ref,...keys) => ({path:[ref.path,...keys].filter(Boolean).join('/'), list:true});
export const doc = (ref,...keys) => {
    if (!keys.length) keys = [mock.uid + '-id'];
    return {path:collection(ref,...keys).path, id:keys.at(-1)};
};
const snapshot = (ref, data, meta={}) => {
    const metadata = {fromCache:false, hasPendingWrites:false, ...meta};
    const children = Object.keys(data).filter(k => k.startsWith(ref.path+'/') &&
        k.split('/').length === ref.path.split('/').length + 1);
    if (!ref.list) {
        const value = structuredClone(data[ref.path]);
        return {metadata, id:ref.id, exists:()=>!!value, data:()=>structuredClone(value)};
    }
    const docs = children.map(k => snapshot({path:k,id:k.split('/').at(-1)},data,meta));
    return {metadata, docs, forEach:cb => docs.forEach(cb)};
};
export function onSnapshot(ref,options,cb,error) {
    if (typeof options === 'function') cb=options;
    const sub = {ref, error, send:(data,meta) => cb(snapshot(ref,data,meta))};
    mock.active.add(sub);
    mock.attached.push(ref.path);
    queueMicrotask(() => {
        if (mock.active.has(sub)) {
            sub.send({}, {fromCache:true});
            if (!mock.hold.has(ref.path)) sub.send(mock.data);
        }
    });
    return () => mock.active.delete(sub);
}
export const getDocsFromServer = async ref => {
    mock.queries.push(ref.path);
    return snapshot(ref,mock.data);
};
export const getDocs = getDocsFromServer;
export const getDoc = getDocsFromServer;
export function runTransaction(db, body) {
    return (async () => {
        const writes = [];
        const tx = {
            get:async ref => { mock.reads.push(ref.path); return snapshot(ref,mock.data); },
            update:(ref,value) => writes.push({key:ref.path,value,op:'update'}),
            set:(ref,value) => writes.push({key:ref.path,value,op:'set'}),
            delete:ref => writes.push({key:ref.path,op:'delete'})
        };
        if (mock.block) await new Promise(resolve => { mock.resume=resolve; });
        if (mock.reject) { mock.reject=false; throw Object.assign(new Error('offline'),{code:'unavailable'}); }
        const result = await body(tx);
        const changed = [];
        for (const w of writes) {
            changed.push(w.key);
            mock.writes.push(w);
            if (w.op === 'delete') delete mock.data[w.key];
            else if (w.op === 'set') mock.data[w.key] = w.value;
            else {
                for (const [field,value] of Object.entries(w.value)) {
                    const parts=field.split('.');
                    let obj=mock.data[w.key];
                    for (const key of parts.slice(0,-1)) obj=obj[key] ??= {};
                    obj[parts.at(-1)]=value;
                }
            }
        }
        if (!mock.delayEcho) mock.publish(changed);
        return result;
    })();
}
export const updateDoc = (ref,v) => runTransaction(null,tx => tx.update(ref,v));
export const setDoc = (ref,v) => runTransaction(null,tx => tx.set(ref,v));
export const addDoc = async (ref,v) => {const target=doc(ref); await setDoc(target,v);return target;};
`;
const pin = '1234', session = 'sessions/'+pin, players = session+'/players', answers = session+'/private/answers';
const key = 'pa_sparet_player_'+pin;
const initial = {
    [session]: {
        gameState: 'lobby', creatorUid:'teacher', createdAt:'A', revision:0, teams:[], roster:{},
        boards:['Första','Andra'].map(q => ({clues:[1,2,3,4,5].map(i => q+' '+i)})),
        currentBoardIndex:0, currentClueIndex:0
    },
    [answers]:{answers:['Is','Vatten']}
};
async function open(browser, pageName, uid, data=initial, options={}) {
    const page = await browser.newPage({viewport:{width:375,height:610}});
    page.setDefaultTimeout(4500);
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    page.on('dialog', d=>{
        page.errors.push('Oväntad dialog: '+d.message());
        return d.dismiss();
    });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname === 'www.gstatic.com') return route.fulfill({contentType:'text/javascript',body:sdk});
        if (url.origin+'/' === origin && /\.(js|html|json)$/.test(url.pathname)) {
            const file=path.join(__dirname,'..',path.basename(url.pathname));
            return route.fulfill({body:fs.readFileSync(file),contentType:url.pathname.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8'});
        }
        return route.fulfill({contentType:'text/javascript',body:''});
    });
    await page.addInitScript(({data,uid,options,key})=>{
        if (uid === 'teacher') localStorage.setItem('pa_sparet_admin_1234','A');
        if (options.id) localStorage.setItem(key,options.id);
        const auth = {currentUser:options.guest ? null : { uid }, authStateReady:async()=>{}};
        window.mock = {
            data, uid, auth, reads:[], queries:[], writes:[], attached:[], signIns:0,
            active:new Set(), authEvents:new Set(), hold:new Set(options.hold),
            publish(changed,meta) {
                for (const sub of [...this.active]) {
                    if (changed.some(k=>k===sub.ref.path || (sub.ref.list && k.startsWith(sub.ref.path+'/')))) sub.send(this.data,meta);
                }
            }
        };
        if (options.random) Math.random=()=>options.random.shift() ?? 0.1;
    },{data,uid,options,key});
    await page.goto(origin+pageName+'?session='+pin);
    return page;
}

const state = page => page.evaluate(()=>mock.data);
const count = page => page.evaluate(()=>mock.writes.length);
const show = (page,text) => page.locator('#app').getByText(text,{exact:false}).first().waitFor({state:'attached'});
async function sync(from, to, keys) {
    const data=await state(from);
    await to.evaluate(({data,keys})=>{
        for (const k of keys) {
            if (data[k]) mock.data[k]=data[k]; else delete mock.data[k];
        }
        mock.publish(keys);
    },{data,keys});
}
async function hostAction(host, action) {
    await host.evaluate(fn=>window[fn](),action);
}
async function join(page, name) {
    await page.fill('#playerName',name);
    await page.evaluate(()=>Promise.all([joinGame(new Event('submit')),joinGame(new Event('submit'))]));
    await show(page, 'Hej '+name);
    assert.equal(await count(page),1);
}
async function submit(page, text) {
    await page.fill('#answerInput',text);
    await page.evaluate(()=>Promise.all([lockAnswer(new Event('submit')),lockAnswer(new Event('submit'))]));
}

test('klassrum med avbrott och fördröjda händelser', {timeout:75000}, async t=>{
    const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    t.after(()=>browser.close());
    const host=await open(browser,'host.html','teacher',initial,{hold:[answers]});
    await host.waitForFunction(()=>mock.attached.length===3);
    await show(host,'Laginställningar');
    assert.equal(await host.locator('#teamSize').count(),1);
    await host.evaluate(ref=>mock.publish([ref]),answers);
    await show(host,'Laginställningar');
    const a=await open(browser,'play.html','alice',initial,{guest:true});
    const b=await open(browser,'play.html','bob');
    const alice=players+'/alice-id', bob=players+'/bob-id';
    await join(a,'Alice');
    await join(b,'Bob');
    assert.equal(await a.evaluate(()=>mock.signIns),1);
    assert.equal(await b.evaluate(()=>mock.signIns),0);
    await sync(a,host,[alice]);
    await sync(b,host,[bob]);
    await hostAction(host,'randomizeTeams');
    for (const p of [a,b]) {
        await sync(host,p,[session]);
        await show(p,'Ditt lag');
        assert.equal(await p.evaluate(()=>mock.active.size),2);
    }
    await host.evaluate(()=>Promise.all([startGame(),startGame()]));
    assert.equal(await count(host),2);
    for (const p of [a,b]) await sync(host,p,[session]);
    await a.fill('#answerInput','Gammal gissning');
    await a.evaluate(()=>{window.original=document.querySelector('#answerInput');original.setSelectionRange(3,3);});
    await hostAction(host,'nextClue');
    await sync(host,a,[session]);
    await sync(host,b,[session]);
    assert.ok(await a.evaluate(()=>original===document.activeElement && original.selectionStart===3));
    await show(a,'Första 2');
    await submit(b,' is ');
    await sync(b,host,[bob]);
    await show(b,'Svar låst!');
    await b.evaluate(()=>openUnlockModal());
    await hostAction(host,'revealAnswer');
    await sync(host,b,[session]);
    await show(b,'RÄTT!');
    await b.evaluate(()=>confirmUnlock());
    assert.equal(await count(b),2);
    await host.evaluate(()=>markAnswer('bob-id',false));
    await sync(host,b,[bob]);
    await show(b,'FEL!');
    await hostAction(host,'nextQuestion');
    // Alice har aldrig fått facit, uppdaterat sitt dokument eller skickat en gissning.
    await sync(host,a,[session]);
    await show(a,'Andra 1');
    assert.equal(await a.inputValue('#answerInput'),'');
    assert.ok(await a.evaluate(()=>!original.isConnected && document.activeElement.id!=='answerInput'));
    assert.equal(await count(a),1);
    await sync(host,b,[session]);
    await a.evaluate(ref=>mock.publish([ref],{fromCache:true}),session);
    await submit(a,'Vatten');
    assert.equal(await count(a),1);
    await a.evaluate(ref=>mock.publish([ref]),session);
    await a.evaluate(()=>{mock.reject=true;});
    await submit(a,'Vatten');
    assert.equal(await a.inputValue('#answerInput'),'Vatten');
    assert.equal(await a.isEnabled('#lockBtn'),true);
    await submit(a,'Vatten');
    await a.evaluate(()=>{openUnlockModal();return confirmUnlock();});
    await submit(a,'Vatten');
    await sync(a,host,[alice]);
    await b.evaluate(()=>{mock.block=true;});
    await b.fill('#answerInput','Vatten');
    await b.evaluate(()=>{window.write=lockAnswer(new Event('submit'));});
    await hostAction(host,'revealAnswer');
    await sync(host,b,[session]);
    await b.evaluate(()=>{mock.resume();return window.write;});
    assert.equal(await count(b),2);
    await show(b,'Du svarade tyvärr inte');
    await sync(host,a,[session]);
    await show(a,'+5 poäng');
    await hostAction(host,'nextQuestion');
    for (const p of [a,b]) {
        await sync(host,p,[session]);
        await show(p,'Bra kämpat!');
        await show(p,'2.5 p');
        assert.deepEqual(await p.evaluate(()=>[mock.active.size,mock.queries.length,mock.attached.length]),[0,0,2]);
    }
    await show(host,'2.5');
    assert.deepEqual(await host.evaluate(()=>[mock.active.size,mock.queries.length]),[0,1]);
    for (const p of [host,a,b]) assert.deepEqual(p.errors,[]);
    const stats=await Promise.all([host,a,b].map(p=>p.evaluate(()=>[mock.reads.length,mock.writes.length])));
    console.log('Transaktionsläsningar och skrivningar före städning (värd, Alice, Bob)',stats);
    // Värd: lag, start, ledtråd, facit, rättning, nästa, facit, slut.
    // Alice: gå med, lås, öppna, lås. Bob: gå med, lås, avvisad efter facit.
    assert.deepEqual(stats,[[8,8],[7,4],[4,2]]);
    await host.waitForFunction(()=>!mock.data['sessions/1234'],null,{timeout:8000});
    assert.deepEqual(await state(host),{});
});

test('omladdning, sena anslutningar och avslutade lyssnare', {timeout:60000}, async t=>{
    const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    t.after(()=>browser.close());
    const data=structuredClone(initial);
    const id='old', me=players+'/'+id;
    const s=data[session];
    s.gameState='playing';
    s.teams=[{id:'team_late',name:'Sent anslutna',color:'#64748b'}];
    data[me]={uid:'alice',teamId:null,name:'A',answers:{}};
    const p=await open(browser,'play.html','alice',data,{id,hold:[me]});
    await p.waitForFunction(()=>mock.attached.length===2);
    assert.equal(await p.locator('#joinBtn').count(),0);
    await p.evaluate(ref=>mock.publish([ref]),me);
    await show(p,'Sent anslutna');
    for (let i=1;i<=4;i++) {
        await p.evaluate(({session,i})=>{
            mock.data[session].currentClueIndex=i;
            mock.publish([session]);
        },{session,i});
        await show(p,'Första '+(i+1));
    }
    await p.evaluate(ref=>{
        mock.data[ref].currentBoardIndex=1;
        mock.data[ref].currentClueIndex=0;
        mock.publish([ref]);
    },session);
    await show(p,'Andra 1');
    assert.equal(await p.locator('[data-clue]').count(),1);
    assert.equal(await count(p),0);
    await p.evaluate(()=>{for(const fn of mock.authEvents)fn(mock.auth.currentUser);});
    assert.equal(await p.evaluate(()=>mock.attached.length),2);
    await p.evaluate(ref=>{
        mock.data[ref].banned=true;mock.publish([ref]);
    },me);
    await show(p,'tagit bort');
    assert.equal(await p.evaluate(()=>mock.active.size),0);
    const q=await open(browser,'play.html','bob',data,{id});
    await q.waitForSelector('#joinBtn');
    assert.equal(await q.evaluate(k=>localStorage.getItem(k),key),null);
    await q.fill('#playerName','Bob');
    await q.evaluate(()=>joinGame(new Event('submit')));
    await show(q,'Sent anslutna');
    assert.equal(await q.evaluate(()=>mock.active.size),2);
    await q.evaluate(()=>[...mock.active][0].error({code:'permission-denied'}));
    await show(q,'saknar åtkomst');
    assert.equal(await q.evaluate(()=>mock.active.size),0);
    const h=await open(browser,'host.html','teacher',data);
    await show(h,'Nästa ledtråd');
    await h.evaluate(ref=>{
        mock.data[ref].currentBoardIndex=1;
        mock.data[ref].revision++;
        return nextClue();
    },session);
    assert.equal(await count(h),0);
    await show(h,'Andra 1');
    await h.evaluate(ref=>{
        mock.data[ref].gameState='finished';
        mock.publish([ref],{hasPendingWrites:true});
    },session);
    assert.equal(await h.evaluate(()=>mock.active.size),2);
    await h.evaluate(ref=>{delete mock.data[ref];mock.publish([ref]);},session);
    assert.equal(await h.evaluate(()=>mock.active.size),0);
    await p.goto(origin+'play.html?session='+pin+'&game=old');
    await show(p,'stängt');
    assert.deepEqual(await p.evaluate(()=>[mock.active.size,mock.attached.length,mock.writes.length]),[0,1,0]);
    for(const page of [h,p,q]) assert.deepEqual(page.errors,[]);
});

test('spelstart, upptagen PIN, dubbla klick och snabbstart', {timeout:50000},async t=>{
    const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    t.after(()=>browser.close());
    const p=await open(browser,'index.html','teacher');
    assert.deepEqual(p.errors,[]);
    await p.waitForFunction(()=>typeof window.startSession==='function');
    await p.evaluate(async ()=>{
        const pins=[234.5/9000, 0.5];
        Math.random=()=>pins.shift() ?? 0.6;
        const pack={title:'Spel',boards:[{answer:'A',clues:['a','b','c','d','e']}]};
        await Promise.all([startSession(null,pack),startSession(null,pack)]);
        sessionStorage.setItem('test',JSON.stringify({writes:mock.writes,reads:mock.reads}));
    });
    await p.waitForURL('**/host.html?session=5500&game=*');
    const r=await p.evaluate(()=>JSON.parse(sessionStorage.getItem('test')));
    assert.deepEqual(r.reads,[session,'sessions/5500']);
    assert.deepEqual(r.writes.map(w=>w.key),['sessions/5500','sessions/5500/private/answers']);
    assert.equal(r.writes[0].value.boards[0].answer,undefined);
    assert.deepEqual(p.errors,[]);
    await p.goto(origin+'fysik7.html');
    await p.locator('button').click();
    await p.waitForURL(/host\.html\?session=\d{4}&game=/);
    const saved=await p.evaluate(()=>JSON.parse(localStorage.getItem('pa_sparet_saved_boards')));
    assert.equal(saved.filter(b=>b.title.includes('Fysik 7')).length,1);
    assert.deepEqual(p.errors,[]);
});

test('snabba klick fungerar innan lyssnaren hunnit ikapp och inga notiser flyttar innehåll', {timeout:45000}, async t=>{
    const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    t.after(()=>browser.close());
    const data=structuredClone(initial);
    const game=data[session];
    game.gameState='playing';
    game.teams=[{id:'one',name:'Lag 1',color:'#384867'}];
    game.roster={me:{teamId:'one',name:'Test'}};
    data[players+'/me']={name:'Test',uid:'test',teamId:null,banned:false,answers:{}};
    const h=await open(browser,'host.html','teacher',data);
    await show(h,'Första 1');
    assert.equal(await h.evaluate(()=>mock.settings.experimentalForceLongPolling),true);
    await h.evaluate(()=>{mock.delayEcho=true;});
    for (let i=2;i<=5;i++) {
        await h.evaluate(()=>Promise.all([nextClue(),nextClue()]));
        await show(h,'Första '+i);
        assert.equal(await count(h),i-1);
        assert.ok(await h.locator('#toast').isHidden());
    }
    // Försenad gammal händelse följd av en dubblett av den nya.
    await h.evaluate(ref=>{
        const current=mock.data[ref];
        mock.data[ref]={...current,revision:1,currentClueIndex:1};
        mock.publish([ref]);
        mock.data[ref]=current;
        mock.publish([ref]);
    },session);
    await show(h,'Första 5');
    await hostAction(h,'revealAnswer');
    await hostAction(h,'nextQuestion');
    await show(h,'Andra 1');
    await h.evaluate(()=>{mock.reject=true;});
    await hostAction(h,'nextClue');
    await show(h,'Andra 1');
    assert.match(await h.locator('#toast').innerText(),/sparades inte/);
    const p=await open(browser,'play.html','test',data,{id:'me'});
    await show(p,'Första 1');
    await p.fill('#answerInput','En gissning');
    const measure=page=>page.evaluate(()=>{
        const {x,y,width,height}=document.getElementById('app').getBoundingClientRect();
        return [x,y,width,height,document.activeElement.id];
    });
    await Promise.all([h,p].map(async page=>{
        assert.equal(await page.locator('#network').count(),0);
        const before=await measure(page);
        await page.evaluate(ref=>{
            mock.publish([ref],{fromCache:true});
            mock.publish([ref]);
        },session);
        assert.deepEqual(await measure(page),before);
        await page.evaluate(ref=>mock.publish([ref],{fromCache:true}),session);
        await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('Väntar'));
        assert.deepEqual(await measure(page),before);
        assert.deepEqual(await page.locator('#toast').evaluate(el=>[
            getComputedStyle(el).position,getComputedStyle(el).pointerEvents,el.hidden
        ]),['fixed','none',false]);
        await page.evaluate(ref=>mock.publish([ref]),session);
        assert.ok(await page.locator('#toast').isHidden());
        assert.deepEqual(page.errors,[]);
    }));
    assert.equal(await p.inputValue('#answerInput'),'En gissning');
    assert.equal(await count(h),6);
});

test('tom lärarflik hämtar en saknad elev en gång medan ordinarie händelser är försenade', {timeout:45000}, async t=>{
    const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    t.after(()=>browser.close());
    const h=await open(browser,'host.html','teacher',initial,{hold:[answers]});
    await show(h,'Väntrum (0)');
    const focus=()=>h.evaluate(()=>{
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
    });
    await h.evaluate(ref=>{
        mock.data[ref]={uid:'test',name:'test',answers:{},banned:false,teamId:null};
    },players+'/one');
    await focus();
    await focus();
    await show(h,'Väntrum (1)');
    await show(h,'test');
    await h.evaluate(ref=>[...mock.active].find(sub=>sub.ref.path===ref).send({}),players);
    await show(h,'Väntrum (1)');
    await h.evaluate(({players,answers})=>mock.publish([players,answers]),{players,answers});
    await focus();
    await h.waitForTimeout(800);
    assert.deepEqual(await h.evaluate(()=>[mock.queries,mock.writes.length,mock.active.size]),[[players],0,2]);
    assert.deepEqual(h.errors,[]);

    // Vanligt fall: lyssnaren hinner leverera före reservhämtningen.
    const live=await open(browser,'host.html','teacher');
    await show(live,'Väntrum (0)');
    await live.evaluate(ref=>{
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        mock.data[ref]={uid:'test',name:'test',answers:{},banned:false,teamId:null};
        mock.publish([ref]);
    },players+'/one');
    await show(live,'Väntrum (1)');
    await live.waitForTimeout(800);
    assert.deepEqual(await live.evaluate(()=>mock.queries),[]);
    assert.deepEqual(live.errors,[]);
});
