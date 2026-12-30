export function formatDecimalQuantity(value:string|null|undefined):string{
 if(value==null||value==="")return "-";
 const match=/^(-?)(\d+)(?:\.(\d+))?$/u.exec(value);
 if(!match)return value;
 const fraction=(match[3]??"").replace(/0+$/u,"");
 return `${match[1]}${new Intl.NumberFormat("id-ID").format(BigInt(match[2]))}${fraction?`,${fraction}`:""}`;
}
