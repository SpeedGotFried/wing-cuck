>
"use strict";document.addEventListener("DOMContentLoaded",()=>{(async()=>{try{let t=await window.iapProctorRef?.IAP_GET_APP_VERSION?.(),n=document.getElementById("app-version");n&&t&&(n.textContent=`v${t}`)}catch{}})();let o=document.getElementById("domain"),s=document.getElementById("submit-btn"),e=document.getElementById("error-msg"),l=document.getElementById("msg"),a,i={};s.disabled=!0,s?.classList.add("disabled-md-button"),s?.classList.remove("md-button"),fetch("https://lex.infosysapps.com/web/jsons/lex-live/native-apps-tenants-default-default-default.json").then(async t=>{(await t.json()).tenants.forEach(r=>{i[r.code.toLowerCase()]=r}),s.classList.remove("disabled-md-button"),s.classList.add("md-button"),s.disabled=!1}).catch(t=>{console.error(t),e.style.display="block",e.style.color="",e.style.background="",e.innerHTML=`
            <div>
              <div style="font-weight:bold; padding:8px 0">Application Launching Failed!</div>
              <div style="padding-bottom:6px">
              Click here to
              <a onclick="location.reload()" style="color:#00aeef; cursor:pointer;">
                reload
              </a>
              or try again after some time.
              </div>
              <div>
              If the issue still persists, <a href="mailto:wingspan-support@infosys.com" style="color:#00aeef;text-decoration:underline;">report here</a>.
              </div>
            </div>
            `,s.disabled=!0,o.disabled=!0,s.classList.add("disabled-md-button"),s.classList.remove("md-button")}),s.addEventListener("click",()=>{let t=o.value?.trim();e.style.display="none",d(t)}),o.addEventListener("keydown",t=>{if(console.log(t),e.style.display="none",t.key==="Enter"&&o.value){let n=o.value?.trim();d(n)}});function d(t){if(!t)e.style.display="block",e.textContent="Please enter a code or URL.",clearTimeout(a),a=setTimeout(()=>{e.style.display="none"},3e3);else if(t&&i[t.toLowerCase()]||Object.values(i).some(n=>t.startsWith(n.url)||n.subdomain&&t.includes(n.subdomain)&&t.startsWith("https://"))){let n=i[t.toLowerCase()]||{url:t};window.commonRef.UPDATE_DOMAIN(n),l.textContent="Loading ...",l.style.display="block"}else e.style.display="block",e.textContent="Invalid code or URL. Please try again.",clearTimeout(a),a=setTimeout(()=>{e.style.display="none"},3e3)}});
//# sourceMappingURL=choose-domain.js.m