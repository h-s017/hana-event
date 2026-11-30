import {attendance} from '../../availability.mjs';
import {candidates,eventSlug,slotCapacity,slotDurations} from '../../catalogue.mjs';

const slots = candidates(attendance)
  .filter(slot=>slot.available.length>0)
  .map(slot=>{
    const start = Date.parse(slot.date+'T'+slot.time+':00+08:00');
    const end = start+slotDurations[slot.time]*60_000;
    const mixes = slot.available.reduce((all,plan)=>all.concat(all.map(mix=>mix+plan)),['']).slice(1).sort();
    return {...slot,start,end,mixes,capacity:slotCapacity};
  })
  .filter(slot=>slot.start>Date.now())
  .sort((a,b)=>a.end-b.end || a.start-b.start);

// Greedy by finish time opens the largest set of nonoverlapping confirmed slots.
let previousEnd = 0;
const selected = slots.filter(slot=>{
  if (slot.start<previousEnd) return false;
  previousEnd = slot.end;
  return true;
});

if (process.argv.includes('--sql')) {
  const quote = value=>"'"+value.replaceAll("'","''")+"'";
  for (const slot of selected) {
    console.log(`UPDATE event_slots SET status='open', capacity=${slot.capacity}, mixes=${quote(JSON.stringify(slot.mixes))}
WHERE event_slug=${quote(eventSlug)} AND id=${quote(slot.id)} AND status='interest' AND team_mask=${slot.teamMask};`);
  }
} else {
  console.log(JSON.stringify(selected.map(({date,time,available,mixes,capacity})=>({date,time,available,mixes,capacity})),null,2));
}
