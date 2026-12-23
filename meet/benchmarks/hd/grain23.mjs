// Estimate the frame-to-frame variation of the grain gate on an unmoving
// neutral surface, especially near its activation threshold. Each of the four
// sites per diagonal samples independent 2x2-block chroma and common luma.
const clamp=x=>Math.min(1,Math.max(0,x))
function smooth(a,b,x){
  const y=clamp((x-a)/(b-a))
  return y*y*(3-2*y)
}
let seed=2150
const u=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)-.5
const variate=()=>2*(u()+u()+u())
const round=n=>Math.round(n*100000)/100000
const levels=[32,64,96,128]
const values=new Float64Array(12)
const wide=process.argv.includes('--wide')
console.log('sigma,probes,frames,average,sd,meanChange')
for(const sigma of [0,1,2,2.5,3,3.5,4,5.5]) {
  const frames=1000
  const rows=levels.map(()=>({sum:0,ss:0,delta:0}))
  for(let frame=0;frame<frames;frame++){
    let total=0
    for(let n=1;n<=128;n++){
      for(let j=0;j<12;j+=3){
        const common=variate()
        for(let k=0;k<3;k++)values[j+k]=Math.round(sigma*(common+variate()))
      }
      let signal=0,span=0
      for(let c=0;c<3;c++){
        const a=values[c],b=values[c+3],d=values[c+6],e=values[c+9]
        signal=Math.max(signal,Math.abs(a+e-b-d))
        span=Math.max(span,Math.abs(a-e),Math.abs(b-d))
      }
      total+=smooth(6,22,signal)*(1-smooth(28,70,span))
      if(n%32)continue
      const amount=wide?smooth(.14,.60,total/n):smooth(.18,.52,total/n)
      const row=rows[n/32-1]
      row.sum+=amount
      row.ss+=amount*amount
      if(frame)row.delta+=Math.abs(amount-row.last)
      row.last=amount
    }
  }
  for(const [j,row] of rows.entries()){
    const mean=row.sum/frames
    console.log([sigma,levels[j],frames,round(mean),round(Math.sqrt(Math.max(0,row.ss/frames-mean*mean))),round(row.delta/(frames-1))].join(','))
  }
}
