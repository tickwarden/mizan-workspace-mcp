// AI-written (Claude): one stylesheet for the pages Mizan shows in a browser (sign-in, accounts, device, input forms, admin).
// Inline on purpose: the pages send `style-src 'unsafe-inline'` and nothing else.
export const PAGE_STYLE=`:root{color-scheme:light dark;--bg:#f3f6fb;--panel:#ffffff;--fg:#0f1b2d;--muted:#5b6b82;--line:#d5dee9;--accent:#11a27a;--accent2:#0ea5e9;--err:#b42318;--errbg:#fdecea;--code:#eef3f9}
@media (prefers-color-scheme:dark){:root{--bg:#0a1220;--panel:#131f32;--fg:#e7edf7;--muted:#9aabc2;--line:#273851;--accent:#48d1a0;--accent2:#38bdf8;--err:#ff9b9b;--errbg:#3a1c22;--code:#0f1a2b}}
*{box-sizing:border-box}
html{background:var(--bg);min-height:100%}
body{margin:7vh auto;max-width:680px;padding:1rem;color:var(--fg);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(900px 480px at 0% -10%,color-mix(in srgb,var(--accent) 15%,transparent),transparent 65%),radial-gradient(800px 460px at 105% 0%,color-mix(in srgb,var(--accent2) 13%,transparent),transparent 65%),var(--bg);background-attachment:fixed}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
body>*{animation:rise .45s ease both}
body>:nth-child(2){animation-delay:.05s}
body>:nth-child(3){animation-delay:.1s}
body>:nth-child(4){animation-delay:.15s}
h1{font-size:clamp(1.55rem,4vw,2.1rem);line-height:1.2;letter-spacing:-.02em;margin:.2rem 0 .7rem}
h1::after{content:"";display:block;width:46px;height:3px;border-radius:3px;margin-top:.55rem;background:linear-gradient(90deg,var(--accent),var(--accent2))}
h2{font-size:1.15rem;margin:.2rem 0 .5rem}
p{margin:.5rem 0}
section,.card,.panel,.box{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:1.2rem 1.35rem;margin:1rem 0;box-shadow:0 18px 40px -28px rgba(0,0,0,.45);transition:border-color .25s,box-shadow .25s}
section:hover,.card:hover,.panel:hover,.box:hover{border-color:color-mix(in srgb,var(--accent) 40%,var(--line));box-shadow:0 22px 44px -28px rgba(0,0,0,.5)}
label{display:block;font-weight:650;margin:1rem 0 .3rem}
input,textarea,select{font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:.65rem .8rem;width:100%;margin:.25rem 0 .6rem;transition:border-color .2s,box-shadow .2s}
input[type=checkbox],input[type=radio]{width:auto;margin:0 .5rem 0 0;accent-color:var(--accent)}
input:focus,textarea:focus,select:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 24%,transparent)}
textarea{min-height:8em}
button{font:inherit;font-weight:650;cursor:pointer;color:#04231a;background:linear-gradient(135deg,var(--accent),var(--accent2));border:0;border-radius:10px;padding:.65rem 1.1rem;margin:.25rem 0;transition:transform .15s,box-shadow .2s,opacity .2s;box-shadow:0 10px 22px -14px var(--accent)}
form>button{width:100%}
button:hover{transform:translateY(-1px);box-shadow:0 14px 26px -14px var(--accent)}
button:active{transform:scale(.98)}
button:disabled{opacity:.5;cursor:not-allowed;transform:none;box-shadow:none}
button.secondary{background:transparent;color:var(--fg);border:1px solid var(--line);box-shadow:none}
button:focus-visible,a:focus-visible{outline:3px solid color-mix(in srgb,var(--accent) 60%,transparent);outline-offset:2px}
a{color:var(--accent);text-decoration:none;background:linear-gradient(currentColor,currentColor) 0 100%/0 1px no-repeat;transition:background-size .3s}
a:hover{background-size:100% 1px}
code{background:var(--code);border:1px solid var(--line);border-radius:6px;padding:.08em .35em;font-size:.92em;overflow-wrap:anywhere}
.error,[role=alert]{background:var(--errbg);color:var(--err);border:1px solid color-mix(in srgb,var(--err) 45%,transparent);border-radius:10px;padding:.7rem .9rem;margin:.8rem 0}
.muted,.sub,.status,small{color:var(--muted);font-size:14px}
.details{white-space:pre-wrap;overflow-wrap:anywhere}
ul{list-style:none;padding:0;margin:.6rem 0}
li{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:.6rem 0;border-bottom:1px solid var(--line)}
li:last-child{border-bottom:0}
.option{display:flex;gap:10px;align-items:flex-start;padding:.7rem;border:1px solid var(--line);border-radius:10px;margin:.5rem 0;transition:border-color .2s,background .2s}
.option:hover{border-color:var(--accent)}
@media (max-width:480px){body{margin:3vh auto}section,.card,.panel,.box{padding:1rem}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}`;
