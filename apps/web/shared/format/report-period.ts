export function reportPeriod(params:Record<string,string|string[]|undefined>,now=new Date()){
  const today=new Date(now.getTime()+7*3600000).toISOString().slice(0,10);
  const from=params.from===undefined?`${today.slice(0,7)}-01`:params.from;
  const to=params.to===undefined?today:params.to;
  const timestamp=(value:unknown)=>{
    if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/u.test(value))throw new Error("REPORT_PERIOD_INVALID");
    const time=Date.parse(`${value}T00:00:00+07:00`);
    if(!Number.isFinite(time)||new Date(time+7*3600000).toISOString().slice(0,10)!==value)throw new Error("REPORT_PERIOD_INVALID");
    return time;
  };
  const start=timestamp(from),end=timestamp(to)+86400000;
  if(end<=start||end-start>366*86400000)throw new Error("REPORT_PERIOD_INVALID");
  return{from:from as string,to:to as string,fromTimestamp:new Date(start).toISOString(),toTimestamp:new Date(end).toISOString()};
}
