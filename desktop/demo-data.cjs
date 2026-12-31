module.exports = version => new Map([
  ['bridge:status', () => ({
    version:1, processes:{workerCandidates:0,controllerCandidates:0},
    queue:{state:'available',counts:{previewed:1,no_changes:1},other:0}
  })],
  ['bridge:projects', () => ({
    version:1,source:'local-registry',
    rows:[{id:'demo-card',enabled:true,files:{read:1,write:0},readiness:'ready',readinessReason:null,remote:'none'}]
  })],
  ['bridge:tasks', () => ({
    state:'available',truncated:false,
    rows:[
      {id:'demo-1',project:'demo-card',file:'index.html',stage:'previewed',number:1},
      {id:'demo-2',project:'demo-card',file:'styles.css',stage:'no_changes',number:2}
    ]
  })],
  ['bridge:preview', id => id==='demo-1' ? {
    state:'available',file:'index.html',before:'<h1>Demo</h1>\n',
    after:'<h1>NULL Bridge</h1>\n',reviewId:'demo-1'
  } : {state:'unavailable'}],
  ['bridge:finance', () => ({usage:{state:'available',models:[]},budget:{state:'missing'}})],
  ['bridge:models', () => ({paidExecution:false,catalog:{state:'missing',time:null},rows:[]})],
  ['bridge:logs', () => ({
    state:'available',rows:[{time:'2026-01-01T12:00:00.000Z',issue:1,status:'completed'}]
  })],
  ['bridge:settings', () => ({version,paidExecution:false})]
]);
