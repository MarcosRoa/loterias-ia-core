'use strict';
// Read-only inventory. Never creates state, repairs ledger, transfers files or logs credentials.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
function inspect(env=process.env){
  const mount=env.RAILWAY_VOLUME_MOUNT_PATH,configured=env.LOTTERY_OPERATIONAL_DATA_DIR||env.ANCHOR_DATA_DIR;
  const root=mount||configured;
  const report={hasMountedVolume:Boolean(mount),hasConfiguredDataDir:Boolean(configured),mountMatchesConfigured:Boolean(mount&&configured&&path.resolve(mount)===path.resolve(configured)),state:'not-configured',anchor:'not-configured',resendKeyConfigured:Boolean(env.RESEND_API_KEY),apiKeyConfigured:Boolean(env.API_SECRET_KEY),externalAnchorConfigured:Boolean(env.LOTTERY_EXTERNAL_ANCHOR_URL&&env.LOTTERY_EXTERNAL_ANCHOR_TOKEN&&env.LOTTERY_EXTERNAL_ANCHOR_STATE_ID)};
  if(root){
    assert.ok(path.isAbsolute(root),'Volume path must be absolute');
    const st=fs.lstatSync(root);assert.ok(st.isDirectory()&&!st.isSymbolicLink(),'Directório de volume inválido');
    const entries=fs.readdirSync(root);report.volumeEntries=entries.length;
    for(const [property,name] of [['state','lottery-state'],['anchor','anchor.json']]){
      const f=path.join(root,name);report[property]=fs.existsSync(f)?'present':'absent';
    }
    if(report.state==='present'){
      const state=path.join(root,'lottery-state'),f=path.join(state,'ledger','generations.jsonl');
      const s=fs.lstatSync(state);assert.ok(s.isDirectory()&&!s.isSymbolicLink(),'Estado inválido');
      report.checkpointPresent=fs.existsSync(path.join(state,'generation-checkpoint.json'));
      report.enrollmentPresent=fs.existsSync(path.join(state,'generation-checkpoint-enrollment.json'));
      if(fs.existsSync(f)){const s=fs.lstatSync(f);assert.ok(s.isFile()&&!s.isSymbolicLink(),'Ledger inválido');report.ledgerBytes=s.size;}
    }
  }
  return report;
}
if(require.main===module){try{console.log(JSON.stringify(inspect(),null,2));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={inspect};
