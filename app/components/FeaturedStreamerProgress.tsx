"use client";

import {useEffect,useState} from "react";
import {createClient} from "@/lib/supabase";

type Progress={display_name:string;slug:string;xp:number;level:number;next_level_xp:number;is_preview?:boolean;awards:{xp_amount:number;description:string;created_at:string}[]};

export default function FeaturedStreamerProgress({slug}:{slug:string}){
  const [progress,setProgress]=useState<Progress|null>(null);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let active=true;
    void createClient().rpc("get_featured_streamer_progress",{p_slug:slug}).then(({data,error})=>{
      if(!active)return;
      if(!error&&data)setProgress(data as Progress);
      setLoading(false);
    });
    return()=>{active=false;};
  },[slug]);
  if(loading||!progress||progress.slug!==slug)return null;
  const currentLevelFloor=progress.level===1?0:progress.level===2?25:progress.level===3?125:progress.level===4?275:progress.level===5?475:725+(progress.level-6)*250;
  const span=Math.max(1,progress.next_level_xp-currentLevelFloor);
  const percent=Math.max(0,Math.min(100,((progress.xp-currentLevelFloor)/span)*100));
  const remaining=Math.max(0,progress.next_level_xp-progress.xp);
  return <section aria-label="Featured Streamer progression" className="mt-6 w-full overflow-hidden rounded-2xl border border-violet-300/25 bg-gradient-to-r from-violet-500/[0.12] via-[#171522] to-[#111019] p-5 shadow-[0_12px_36px_rgba(0,0,0,0.18)] sm:p-6">
    <div className="grid grid-cols-1 items-center gap-5 md:grid-cols-[minmax(0,0.9fr)_minmax(0,2fr)_auto] md:gap-8">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-violet-200/75">Streamer progression</p>
        <div className="mt-2 flex items-baseline gap-2">
          <span className="text-3xl font-black tracking-tight text-white">Level {progress.level}</span>
          <span className="text-xs font-semibold uppercase tracking-[0.16em] text-zinc-300">Streamer</span>
        </div>
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between gap-3 text-xs">
          <span className="font-medium text-zinc-300">Progress to Level {progress.level+1}</span>
          <span className="tabular-nums text-zinc-400">{remaining} XP remaining</span>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-300 transition-all" style={{width:percent+"%"}}/>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 md:block md:text-right">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-400">Total XP</p>
        <p className="text-2xl font-extrabold tabular-nums text-violet-100">{progress.xp} <span className="text-sm font-semibold">XP</span></p>
      </div>
    </div>
    <div className="mt-5 border-t border-white/10 pt-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-400">XP activity</p>
        <p className="text-[10px] text-zinc-500">Latest reward</p>
      </div>
      {progress.awards.length>0?<ul className="mt-3 divide-y divide-white/[0.06]">{progress.awards.slice(0,1).map((award,index)=><li key={award.created_at+index} className="flex items-center justify-between gap-4 py-2 text-sm first:pt-0 last:pb-0"><span className="text-zinc-300">{award.description}</span><strong className="shrink-0 font-semibold text-violet-200">+{award.xp_amount} XP</strong></li>)}</ul>:<p className="mt-3 text-xs text-zinc-500">Your XP rewards will appear here as you earn them.</p>}
    </div>
  </section>;
}
