import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'

// Optional Windows metering for the entire processor package, including
// unrelated system activity. The calibration is local to this machine.
export async function meter21(){
  assert.equal(process.platform,'win32')
  const script=fileURLToPath(new URL('./meter21.ps1',import.meta.url))
  const task=spawn('pwsh',['-NoLogo','-NoProfile','-NonInteractive','-File',script],
    {stdio:['pipe','pipe','inherit'],windowsHide:true})
  const lines=createInterface({input:task.stdout})[Symbol.asyncIterator]()
  const stop=()=>task.stdin.end()
  try{
    assert.equal((await lines.next()).value,'ready')
    return {stop,async sample(){
      task.stdin.write('sample\n')
      const row=(await lines.next()).value
      assert.match(row,/^\d+ \d+$/)
      const [ms,pWh]=row.split(' ').map(Number)
      assert.ok(Number.isSafeInteger(ms)&&Number.isSafeInteger(pWh))
      return {ms,pWh}
    }}
  }catch(error){stop();throw error}
}

const round=x=>Math.round(x*10000)/10000
export function delta21(a,b,seconds){
  if(!a || !b)return
  const ms=b.ms-a.ms
  const joules=(b.pWh-a.pWh)*3.6e-9
  assert.ok(ms>0 && joules>0 && Math.abs(.001*ms-seconds)<Math.max(.5,.05*seconds),'Check energy counter interval')
  return {meterMs:ms,joules:round(joules),watts:round(1000*joules/ms)}
}
