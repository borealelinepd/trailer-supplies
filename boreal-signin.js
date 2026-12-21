/* Boreal sign-in: one sign-in for every borealpd.com app. The same file goes in every app.
   Version 1.2 (1.2: account button at the top right instead of the bottom bar; BorealSignin.names())
   (1.1 added optional mode, BorealSignin.signIn() and the borealsignin event)

   Put this near the end of an app's page, before its other scripts:
     <script>window.BOREAL_SIGNIN={signinPage:'https://borealpd.com/signin/',mount:'header'}</script>
     <script src="boreal-signin.js"></script>
   and add boreal-signin.js to the app's service worker list so it works with no signal.

   What it does:
   - With signal: asks api.borealpd.com who is signed in. Not signed in (or App access unticked in the
     Employees table): goes to the sign-in page, which comes back here afterwards.
   - With no signal: lets the app open if it was signed in on this phone within the last 7 days
     (the Worker's OFFLINE_DAYS), so crews on a lease keep working.
   - Shows a round account button (the person's initials) at the top right. Tapping it shows who is
     signed in and a Sign out button.

   Settings (window.BOREAL_SIGNIN):
     signinPage  the hub's sign-in page (test copy: https://test.borealpd.com/signin/)
     api         https://api.borealpd.com
     mount       where the account button goes: a CSS selector (e.g. 'header') or an element. It is added
                 at the end of that element, pushed right (margin-left:auto). Style it with #boreal-account.
                 Not set or not found: the button floats at the top right of the screen.
     bar         false = no account button (the app shows BorealSignin.user itself)
     test        true = the button also says TEST
     optional    true = the app also works signed out (certs): no cover and no automatic trip to the
                 sign-in page; the app shows its own Sign in button and calls BorealSignin.signIn()
   Other scripts can read window.BorealSignin.user ({email,name}) and call BorealSignin.signOut().
   A "borealsignin" event fires on window whenever the sign-in is checked (event.detail = the user or null).

   BorealSignin.names({positions:['Supervisor']}) -> Promise of [{name, position}]: active people from the
   Employees table for name fields (all active people when positions is empty). Keeps the last list on the
   phone, so it still works with no signal. BorealSignin.cachedNames(opts) gives that copy straight away.
*/
(function(){
  'use strict';
  var cfg=Object.assign({signinPage:'https://borealpd.com/signin/',api:'https://api.borealpd.com',bar:true,test:false,optional:false,mount:null},window.BOREAL_SIGNIN||{});
  var KEY='boreal-signin',NAMES_KEY='boreal-names',HOUR=36e5,lastCheck=0,cover=null,acct=null,menu=null;
  var S=window.BorealSignin={user:null,signOut:signOut,check:check,signIn:signIn,names:names,cachedNames:cachedNames};

  function readLocal(){
    try{var j=JSON.parse(localStorage.getItem(KEY)||'null');if(j&&j.user&&j.offlineUntil>Date.now())return j}catch(e){}
    // Signed in from another borealpd.com app on this phone: the shared bp_user cookie says who.
    var m=/(?:^|;\s*)bp_user=([\w-]+)/.exec(document.cookie);
    if(m){try{var c=JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g,'+').replace(/_/g,'/')))));
      if(c&&c.e&&c.u>Date.now())return{user:{email:c.e,name:c.n||''},offlineUntil:c.u}}catch(e){}}
    return null;
  }
  function save(j){try{localStorage.setItem(KEY,JSON.stringify({user:j.user,offlineUntil:j.offlineUntil}))}catch(e){}}
  function forget(){try{localStorage.removeItem(KEY);localStorage.removeItem(NAMES_KEY)}catch(e){}}
  function goSignin(){location.replace(cfg.signinPage+'?back='+encodeURIComponent(location.href))}
  function signIn(){location.href=cfg.signinPage+'?back='+encodeURIComponent(location.href)}
  function emit(){try{window.dispatchEvent(new CustomEvent('borealsignin',{detail:S.user}))}catch(e){}}

  function el(tag,css,html){var d=document.createElement(tag);if(css)d.style.cssText=css;if(html!=null)d.innerHTML=html;return d}
  function esc(t){return String(t==null?'':t).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}

  function showCover(msg,retry){
    if(!cover){cover=el('div','position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:24px;'
      +'background:#0f1b3d;color:#fff;font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center');
      (document.body||document.documentElement).appendChild(cover)}
    cover.innerHTML='<div style="max-width:340px"><div style="font-size:20px;font-weight:600;margin-bottom:8px">Boreal Field Apps</div><div>'+msg+'</div>'
      +(retry?'<button type="button" style="margin-top:16px;font:600 16px system-ui,sans-serif;min-height:46px;padding:0 22px;border-radius:10px;border:0;background:#e2a21a;color:#13171c">Try again</button>':'')+'</div>';
    if(retry)cover.querySelector('button').onclick=function(){check(true)};
  }
  function hideCover(){if(cover){cover.remove();cover=null}}

  // ---------- account button (top right) and its menu ----------
  var CSS='#boreal-account{display:flex;align-items:center;gap:8px;margin-left:auto;flex:0 0 auto;font:13px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}'
    +'#boreal-account.bs-float{position:fixed;z-index:2147483645;top:calc(10px + env(safe-area-inset-top,0px));right:calc(10px + env(safe-area-inset-right,0px))}'
    +'#boreal-account .bs-btn{width:40px;height:40px;min-width:40px;min-height:40px;padding:0;margin:0;border-radius:50%;border:2px solid #fff;background:#e2a21a;color:#13171c;'
    +'font:700 15px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:.5px;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.3)}'
    +'#boreal-account .bs-btn:focus-visible{outline:3px solid #2f6fed;outline-offset:2px}'
    +'#boreal-account .bs-test{background:#ffd84d;color:#13171c;border-radius:10px;padding:2px 7px;font-weight:700;font-size:11px}'
    +'#boreal-menu{position:fixed;z-index:2147483646;width:260px;max-width:calc(100vw - 20px);background:#fff;color:#13171c;border-radius:12px;'
    +'box-shadow:0 8px 30px rgba(0,0,0,.28);padding:14px;font:15px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:left}'
    +'#boreal-menu .bs-k{font-size:12px;color:#5b6472}#boreal-menu .bs-n{font-weight:700;font-size:16px;margin-top:2px;overflow-wrap:anywhere}'
    +'#boreal-menu .bs-e{font-size:13px;color:#5b6472;overflow-wrap:anywhere}'
    +'#boreal-menu .bs-t{margin-top:8px;font-size:12px;font-weight:700;background:#ffd84d;border-radius:6px;padding:3px 8px;display:inline-block}'
    +'#boreal-menu .bs-out{margin-top:12px;width:100%;min-height:44px;border-radius:10px;border:1px solid #b42318;background:#fff;color:#b42318;font:600 15px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer}';
  function addCss(){if(document.getElementById('boreal-account-css'))return;var st=el('style');st.id='boreal-account-css';st.textContent=CSS;(document.head||document.documentElement).appendChild(st)}
  function initials(u){
    var n=String(u.name||'').replace(/[()\[\]{}.,"]/g,' ').trim().split(/\s+/).filter(Boolean);
    if(n.length>1)return(n[0][0]+n[n.length-1][0]).toUpperCase();
    if(n.length===1)return n[0].slice(0,2).toUpperCase();
    return String(u.email||'?')[0].toUpperCase();
  }
  function mountPoint(){
    var m=cfg.mount;
    if(typeof m==='string'){try{m=document.querySelector(m)}catch(e){m=null}}
    return m&&m.nodeType===1?m:null;
  }
  function showAccount(){
    if(!cfg.bar||!S.user)return;
    addCss();
    if(!acct){
      acct=el('div');acct.id='boreal-account';
      var at=mountPoint();
      if(at)at.appendChild(acct);else{acct.className='bs-float';document.body.appendChild(acct)}
    }
    var who=S.user.name||S.user.email;
    acct.innerHTML=(cfg.test?'<span class="bs-test">TEST</span>':'')
      +'<button type="button" class="bs-btn" aria-haspopup="true" aria-expanded="false" aria-label="Account: '+esc(who)+'" title="'+esc(who)+'">'+esc(initials(S.user))+'</button>';
    acct.querySelector('button').onclick=function(e){e.stopPropagation();if(menu)closeMenu();else openMenu()};
  }
  function hideAccount(){closeMenu();if(acct){acct.remove();acct=null}}
  function openMenu(){
    if(!acct||!S.user)return;
    var b=acct.querySelector('button'),r=b.getBoundingClientRect();
    menu=el('div');menu.id='boreal-menu';menu.setAttribute('role','dialog');menu.setAttribute('aria-label','Account');
    menu.innerHTML='<div class="bs-k">Signed in as</div><div class="bs-n">'+esc(S.user.name||S.user.email)+'</div>'
      +(S.user.name?'<div class="bs-e">'+esc(S.user.email)+'</div>':'')
      +(cfg.test?'<div class="bs-t">TEST COPY</div>':'')
      +'<button type="button" class="bs-out">Sign out</button>';
    menu.style.top=Math.round(r.bottom+8)+'px';
    menu.style.right=Math.max(10,Math.round(document.documentElement.clientWidth-r.right))+'px';
    document.body.appendChild(menu);
    b.setAttribute('aria-expanded','true');
    menu.querySelector('.bs-out').onclick=function(){closeMenu();signOut()};
    menu.addEventListener('click',function(e){e.stopPropagation()});
    setTimeout(function(){document.addEventListener('click',closeMenu);addEventListener('keydown',onKey);addEventListener('resize',closeMenu);addEventListener('scroll',closeMenu,true)},0);
    menu.querySelector('.bs-out').focus();
  }
  function onKey(e){if(e.key==='Escape'){var b=acct&&acct.querySelector('button');closeMenu();if(b)b.focus()}}
  function closeMenu(){
    if(!menu)return;menu.remove();menu=null;
    var b=acct&&acct.querySelector('button');if(b)b.setAttribute('aria-expanded','false');
    document.removeEventListener('click',closeMenu);removeEventListener('keydown',onKey);removeEventListener('resize',closeMenu);removeEventListener('scroll',closeMenu,true);
  }

  // ---------- sign-in check ----------
  function check(force){
    if(!force&&Date.now()-lastCheck<HOUR)return;
    lastCheck=Date.now();
    var had=readLocal();
    if(navigator.onLine===false){if(had||cfg.optional)return;showCover('You need signal once to sign in. Open this app again when you have signal.',true);return}
    var ctl=window.AbortController?new AbortController():null,t=setTimeout(function(){if(ctl)ctl.abort()},10000);
    fetch(cfg.api+'/auth/me',{credentials:'include',cache:'no-store',signal:ctl?ctl.signal:undefined})
      .then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{status:r.status,j:j}})})
      .then(function(x){
        clearTimeout(t);
        if(x.status===200&&x.j.ok){S.user=x.j.user;save(x.j);hideCover();showAccount();emit();return}
        if(x.status===401){forget();if(cfg.optional){S.user=null;hideAccount();emit();return}goSignin();return}
        throw new Error('server '+x.status);
      })
      .catch(function(){ // no answer: weak signal, or the server is down
        clearTimeout(t);
        if(had||cfg.optional)return;
        showCover('Couldn\u2019t check your sign-in. You need signal once to sign in.',true);
      });
  }

  function signOut(){
    forget();S.user=null;
    var go=cfg.optional?function(){hideAccount();emit()}:function(){location.href=cfg.signinPage+'?back='+encodeURIComponent(location.href)};
    fetch(cfg.api+'/auth/signout',{method:'POST',credentials:'include'}).then(go,go);
  }

  // ---------- names of active people, for name fields ----------
  function pick(list,o){
    var want=((o&&o.positions)||[]).map(function(p){return String(p).trim().toLowerCase()}).filter(Boolean);
    return want.length?list.filter(function(p){return want.indexOf(String(p.position||'').toLowerCase())>=0}):list.slice();
  }
  function cachedNames(o){try{var j=JSON.parse(localStorage.getItem(NAMES_KEY)||'null');if(j&&Array.isArray(j.names))return pick(j.names,o)}catch(e){}return[]}
  function names(o){
    if(navigator.onLine===false)return Promise.resolve(cachedNames(o));
    return fetch(cfg.api+'/auth/names',{credentials:'include',cache:'no-store'})
      .then(function(r){return r.json()})
      .then(function(j){
        if(!j||!j.ok||!Array.isArray(j.names))throw new Error('no list');
        try{localStorage.setItem(NAMES_KEY,JSON.stringify({names:j.names,at:Date.now()}))}catch(e){}
        return pick(j.names,o);
      })
      .catch(function(){return cachedNames(o)});
  }

  function start(){
    var had=readLocal();
    if(had){S.user=had.user;showAccount()}else if(!cfg.optional)showCover('Checking your sign-in\u2026',false);
    check(true);
    document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible')check(false)});
    addEventListener('online',function(){if(!S.user)check(true)});
  }
  if(document.body)start();else document.addEventListener('DOMContentLoaded',start);
})();
