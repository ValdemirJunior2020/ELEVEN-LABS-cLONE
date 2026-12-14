const el = id => document.getElementById(id);
let catalog = [], busy = false;
function selectEpisode() {
  const ep = catalog[Number(el("episode-select").value)];
  if(ep) el("episode-script").value=ep.lines.map(l=>l.character+": "+l.text).join("\n");
}
async function init() {
  const res=await fetch("/api/victoria/episodes",{cache:"no-store"});
  if(!res.ok) throw Error(res.status===404?"Server is running an older version. Close the old Voice Studio terminal, restart START-AMD.bat, then refresh this page. (HTTP 404)":"Could not load Victoria and Camille episodes (HTTP "+res.status+").");
  const data=await res.json();catalog=data.episodes;
  el("episode-path").value=data.game_path;
  for(const [i,ep] of catalog.entries()){
    const option=document.createElement("option");option.value=i;option.textContent=ep.number+" — "+ep.title;el("episode-select").append(option);
  }
  selectEpisode();
  el("episode-render").disabled=false;el("season-render").disabled=false;
  el("episode-status").textContent=catalog.length+" episodes ready. Select one or generate all.";
}
async function run(all) {
  if(busy)return;
  if(!catalog.length){el("episode-status").textContent="Episode catalog unavailable. Restart the updated server.";return;}
  busy=true;
  const controls=["episode-render","season-render","episode-select","episode-path"].map(el);
  controls.forEach(b=>b.disabled=true);
  const status=el("episode-status"),progress=el("episode-progress");
  const episodes=all?catalog:[catalog[Number(el("episode-select").value)]];
  progress.max=episodes.reduce((sum,e)=>sum+e.lines.length,0);progress.value=0;
  let generated=0,skipped=0;
  try{
    for(const ep of episodes){
      status.textContent="Rendering episode "+ep.number+" — "+ep.title+" • "+(generated+skipped)+" / "+progress.max+" WAVs processed";
      const res=await fetch("/api/episodes/render",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({episodes:[ep],game_path:el("episode-path").value})});
      const data=await res.json();if(!res.ok)throw Error(typeof data.detail==="string"?data.detail:JSON.stringify(data.detail));
      generated+=data.files.filter(f=>f.status==="generated").length;skipped+=data.files.filter(f=>f.status==="skipped").length;progress.value=generated+skipped;
    }
    status.textContent="Victoria & Camille complete: "+generated+" generated, "+skipped+" preserved. Saved directly to game.";
  }catch(e){status.textContent=e.message+" Retry to resume; completed files are preserved.";}
  finally{busy=false;controls.forEach(b=>b.disabled=false);}
}
el("episode-select").addEventListener("change",selectEpisode);
el("episode-render").addEventListener("click",()=>run(false));
el("season-render").addEventListener("click",()=>run(true));
init().catch(e=>el("episode-status").textContent=e.message);
