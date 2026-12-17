<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Muhammad Irsyad Agusrizal</title>
<style>
:root{--bg:#ffffff;--fg:#1f2328;--card:#f6f8fa;--line:#d0d7de;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--card:#161b22;--line:#30363d}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
main{max-width:920px;margin:0 auto;padding:14vh 16px 40vh;perspective:1100px;overflow-x:clip}
h1{text-align:center;font-size:clamp(1.5rem,5vw,2.4rem);margin:0 0 16vh;letter-spacing:.02em}
.fx{margin:0 0 16vh;transform-origin:left center;will-change:transform,opacity,filter}
.fx img{display:block;width:100%;height:auto}
.ph{display:grid;place-items:center;min-height:220px;border:1px dashed var(--line);border-radius:12px;background:var(--card);opacity:.9}
@media (prefers-reduced-motion:reduce){.fx{transform:none!important;opacity:1!important;filter:none!important}}
</style>
</head>
<body>
<main id="m">
<h1>WAGWAN BRUV!</h1>
</main>
<script>
// [file name in assets/, has dark version]
const parts=[["header-v1",1],["s01",1],["whoami",1],["s03",1],["projects",1],["s04",1],["telemetry",1],["github-stats",1],["rocket-shooter",0],["s05",1],["timeline",1],["experience",1],["s06",1],["stack",1],["footer",1]];
const main=document.getElementById("m");
for(const [n,dark] of parts){
  const box=document.createElement("section");box.className="fx";
  const img=new Image();img.alt=n;img.src="assets/"+n+".svg";
  img.onerror=()=>{box.innerHTML='<div class="ph">'+n+'.svg</div>'};
  if(dark){
    const pic=document.createElement("picture"),s=document.createElement("source");
    s.media="(prefers-color-scheme: dark)";s.srcset="assets/dark/"+n+".svg";
    pic.append(s,img);box.append(pic);
  }else box.append(img);
  main.append(box);
}
const items=[...document.querySelectorAll(".fx")];
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
let queued=false;
function update(){
  queued=false;
  const vh=innerHeight;
  for(const el of items){
    const r=el.getBoundingClientRect();
    // d: 0 when the card's centre sits at the screen centre, 1 when it is at the edge
    const d=Math.abs((r.top+r.height/2-vh/2)/(vh*.6));
    const t=clamp((d-.12)/.88,0,1);
    const e=t*t*(3-2*t);
    el.style.opacity=1-e;
    el.style.filter="blur("+(e*10)+"px) hue-rotate("+(e*70)+"deg) brightness("+(1+e*.6)+")";
    el.style.transform="translateX("+(-e*38)+"%) rotateY("+(-e*90)+"deg) skewY("+(e*5)+"deg)";
  }
}
function req(){if(!queued){queued=true;requestAnimationFrame(update)}}
addEventListener("scroll",req,{passive:true});
addEventListener("resize",req);
addEventListener("load",req);
update();
</script>
</body>
</html>
