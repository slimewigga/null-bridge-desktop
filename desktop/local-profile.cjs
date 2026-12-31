const {mkdir,realpath,writeFile}=require('node:fs/promises');
const {join}=require('node:path');

async function seed(file, value) {
  try { await writeFile(file,JSON.stringify(value)+'\n',{flag:'wx'}); }
  catch (error) { if(error.code!=='EEXIST') throw error; }
}

module.exports=async function initializeProfile(root, development) {
  await mkdir(join(root,'dev6'),{recursive:true});
  await seed(join(root,'projects-dev15.json'),{projects:{}});
  await seed(join(root,'bridge.config.json'),{
    routing:{tiers:{free:['openrouter/openrouter/free'],eco:[],pro:[]}}
  });
  await seed(join(root,'dev6','budget-profile.json'),{
    currency:'RUB',unit:'kopeck',task:0,daily:0,monthly:0,
    allowPaidFallback:false,paidExecutionEnabled:false
  });
  if (development) {
    const sandbox=join(await realpath(root),'sandbox');
    await mkdir(sandbox,{recursive:true});
    if (await realpath(sandbox)!==sandbox) throw Error('UNSAFE_SANDBOX_PATH');
    await seed(join(sandbox,'opencode.json'),{
      agent:{'bridge-text':{mode:'primary',permission:{'*':'deny'}}}
    });
  }
};
