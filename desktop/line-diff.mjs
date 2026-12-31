function lines(text) {
  return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
}

export function lineDiff(before, after) {
  const left=lines(before), right=lines(after), rows=[];
  let a=0, b=0, tail=0;
  function push(kind) {
    const raw = kind==='add'?right[b]:left[a];
    const ending = raw.endsWith('\r\n')?'CRLF':raw.endsWith('\n')?'LF':raw.endsWith('\r')?'CR':'EOF';
    rows.push({kind,text:raw.replace(/(?:\r\n|\r|\n)$/,''),ending,
      before:kind==='add'?null:++a,after:kind==='remove'?null:++b});
  }
  while (a<left.length && b<right.length && left[a]===right[b]) push('same');
  while (tail<left.length-a && tail<right.length-b &&
    left[left.length-tail-1]===right[right.length-tail-1]) tail++;

  const endA=left.length-tail, endB=right.length-tail;
  const startA=a, startB=b, width=endB-startB+1;
  const cells=(endA-startA+1)*width;
  const coarse=cells>1_000_000;
  if (!coarse && a<endA && b<endB) {
    const scores=new Uint32Array(cells);
    const at=(i,j)=>(i-startA)*width+j-startB;
    for(let i=endA-1;i>=startA;i--) {
      for(let j=endB-1;j>=startB;j--) {
        scores[at(i,j)]=left[i]===right[j]?1+scores[at(i+1,j+1)]:
          Math.max(scores[at(i+1,j)],scores[at(i,j+1)]);
      }
    }
    while(a<endA && b<endB) {
      if(left[a]===right[b]) push('same');
      else if(scores[at(a+1,b)]>=scores[at(a,b+1)]) push('remove');
      else push('add');
    }
  }
  while(a<endA) push('remove');
  while(b<endB) push('add');
  while(a<left.length) push('same');
  return {rows,coarse};
}
