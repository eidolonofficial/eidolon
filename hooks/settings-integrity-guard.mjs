// Evaluate the complete proposed JSON against the same manifest the installer creates.
import {relative} from 'node:path';
import {runHook,emitVerdict} from './lib.mjs';
import {proposedFile,settingsTarget,outsideRoot,actorIdentity} from './operation.mjs';
import {manifestAt,handlerKeys,assertManagedWiring,stable} from './policy-manifest.mjs';
const SETTINGS=/(?:^|[\\/])\.claude[\\/]settings(?:\.local)?\.json$/i;
// Keys that run no command, load no code and widen no permission. A change to any other key (env, which reaches every hook
// process; hooks; statusLine; apiKeyHelper and the other helper commands; plugins; MCP servers; permissions other than an
// added deny rule) asks the controller and blocks a worker, since it can switch off or route around every guard.
const INERT=new Set(['$schema','model','effortLevel','maxEffortLevel','alwaysThinkingEnabled','theme','language','verbose','spinnerTipsEnabled','includeCoAuthoredBy','cleanupPeriodDays','disableAllHooks']);
function riskyKeys(before,next){
  const deny=s=>Array.isArray(s.permissions?.deny)?s.permissions.deny:[];
  const same=k=>k==='permissions'?stable({...before.permissions,deny:undefined})===stable({...next.permissions,deny:undefined})&&deny(before).every(r=>deny(next).includes(r))
    :stable(before[k]??(k==='hooks'?{}:null))===stable(next[k]??(k==='hooks'?{}:null));
  return [...new Set([...Object.keys(before),...Object.keys(next)])].filter(k=>!INERT.has(k)&&!same(k));
}
function object(bytes){const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,''));if(!value||Array.isArray(value)||typeof value!=='object')throw Error('Settings must be an object');return value;}
export function evalSettingsIntegrity(j){
  if(!['Write','Edit'].includes(j.tool_name)||outsideRoot(j))return null;
  const block=why=>({kind:'block',label:'SETTINGS INTEGRITY GUARD',why});
  try{
    if(!SETTINGS.test(settingsTarget(j)))return null;
    const proposal=proposedFile(j);
    if(!proposal.after)throw Error('A notebook edit of a settings file cannot be modeled');
    const next=object(proposal.after);
    if(next.disableAllHooks!==undefined&&next.disableAllHooks!==false)return block('The resulting settings disable or invalidate hook enforcement. Review policy maintenance outside ordinary agent execution.');
    const manifest=manifestAt(proposal.root),name=relative(proposal.root,proposal.path).replace(/\\/g,'/');
    const required=manifest?.configurations.find(c=>c.path.toLowerCase()===name.toLowerCase());
    let before={};
    if(required){assertManagedWiring(next,required);if(proposal.present)try{before=object(proposal.before);}catch{/* a broken file being repaired: every key of the new one counts as changed */}}
    else if(proposal.present){
      before=object(proposal.before);
      const previous=handlerKeys(before),actual=handlerKeys(next);
      for(const handler of previous)if(!actual.has(handler))throw Error('Existing handler changed');
      if(before.permissions?.deny){if(!Array.isArray(before.permissions.deny)||!Array.isArray(next.permissions?.deny))throw Error('Invalid deny rules');for(const rule of before.permissions.deny)if(!next.permissions.deny.includes(rule))throw Error('Deny rule removed');}
    }else handlerKeys(next);
    const risky=riskyKeys(before,next);
    if(!risky.length)return null;
    // Only plain key names reach the message, so a crafted key cannot write text into the person's prompt.
    const named=risky.filter(k=>/^[A-Za-z$][\w$-]{0,39}$/.test(k)),keys=(named.join(', ')||'keys')+(named.length<risky.length?' and other keys':'');
    if(actorIdentity(j).worker)return block('A worker cannot change '+keys+' in a settings file: these can run a command, load code into every hook or widen what runs without asking. Return the change to the controller.');
    return {kind:'ask',label:'SETTINGS INTEGRITY GUARD',why:'the proposed settings change '+keys+', which can run a command, load code into every hook or widen what runs without asking. Approve only if you are watching this change.'};
  }catch{return block('The complete proposed settings or managed manifest could not be validated. Exact edits must preserve event, matcher, executable, arguments and deny rules. No configuration values were logged.');}
}
if(process.argv[1]?.replace(/\\/g,'/').endsWith('/settings-integrity-guard.mjs'))runHook(j=>emitVerdict(evalSettingsIntegrity(j)));
