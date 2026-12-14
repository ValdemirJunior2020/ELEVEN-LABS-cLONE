const el = id => document.getElementById(id);
let catalog = [];
let busy = false;
function selectEpisode() {
  const ep = catalog[Number(el("episode-select").value)];
  if (!ep) return;
  el("episode-number").value = ep.number;
  el("episode-title").value = ep.title;
  el("episode-script").value = ep.lines.map(l => l.character + ": " + l.text).join("\n");
}
async function init() {
  const res = await fetch("/api/episodes");
  if (!res.ok) throw Error("Restart Voice Studio to load Episode Studio.");
  const data = await res.json();
  catalog = data.episodes;
  el("episode-path").value = data.game_path;
  for (const [i, ep] of catalog.entries()) {
    const option = document.createElement("option");
    option.value = i;
    option.textContent = ep.number + " — " + ep.title;
    el("episode-select").append(option);
  }
  el("episode-select").value = "1";
  selectEpisode();
}
function edited() {
  return {number:Number(el("episode-number").value), title:el("episode-title").value,
    lines:el("episode-script").value.split(/\r?\n/).filter(s=>s.trim()).map(s=>{
      const m=s.match(/^(Olivia|Sophie):\s*(.+)$/i);
      if(!m) throw Error("Each line must start with Olivia: or Sophie:");
      const sophie=m[1].toLowerCase()==="sophie";
      return {character:sophie?"Sophie":"Olivia",text:m[2],style:sophie?"Dramatic":"Comedy",intensity:sophie?5:3};
    })};
}
async function run(all) {
  if(busy)return;
  busy=true;
  const buttons=[el("episode-render"),el("season-render"),el("season-two-render"),el("season-three-render"),el("garden-render"),el("cooking-render")];
  buttons.forEach(b=>b.disabled=true);
  const status=el("episode-status");
  const started=Date.now();
  const timer=setInterval(()=>status.textContent="Generating on local GPU… "+Math.floor((Date.now()-started)/1000)+" seconds. Keep Studio open.",1000);
  try {
    if(all==="garden" || all==="cooking") {
      const res=await fetch("/api/"+all+"/render",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({game_path:el("episode-path").value})});
      const data=await res.json();
      if(!res.ok)throw Error(typeof data.detail==="string"?data.detail:JSON.stringify(data.detail));
      status.textContent=(all==="garden"?"Garden":"Cooking")+" complete: "+data.files.filter(f=>f.status==="generated").length+" generated, "+data.files.filter(f=>f.status==="skipped").length+" preserved. Saved directly to game.";
      return;
    }
    const episodes=all==="season3"?catalog.filter(ep=>ep.number>=21&&ep.number<=30):all==="season2"?catalog.filter(ep=>ep.number>=11&&ep.number<=20):all?catalog:[edited()];
    let generated=0, skipped=0;
    for(const ep of episodes) {
      status.textContent="Rendering episode "+ep.number+" — "+ep.title;
      const res=await fetch("/api/episodes/render",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({episodes:[ep],game_path:el("episode-path").value})});
      const data=await res.json();
      if(!res.ok)throw Error(typeof data.detail==="string"?data.detail:JSON.stringify(data.detail));
      generated+=data.files.filter(f=>f.status==="generated").length;
      skipped+=data.files.filter(f=>f.status==="skipped").length;
    }
    status.textContent="Complete: "+generated+" generated, "+skipped+" existing WAVs preserved. Saved directly to game.";
  }catch(e){status.textContent=e.message;}
  finally{clearInterval(timer);busy=false;buttons.forEach(b=>b.disabled=false);}
}
el("episode-select").addEventListener("change",selectEpisode);
el("episode-render").addEventListener("click",()=>run(false));
el("season-render").addEventListener("click",()=>run(true));
el("season-two-render").addEventListener("click",()=>run("season2"));
el("season-three-render").addEventListener("click",()=>run("season3"));
el("garden-render").addEventListener("click",()=>run("garden"));
el("cooking-render").addEventListener("click",()=>run("cooking"));
init().catch(e=>el("episode-status").textContent=e.message);
