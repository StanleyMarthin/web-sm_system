export function wovCommercialTerms(value:{executionLocation?:string|null;scopeDescription?:string|null;agreedAmount?:string|null;currencyCode?:string|null}){
 if(!value.executionLocation||value.executionLocation==="ON_SITE"&&!value.scopeDescription&&value.agreedAmount==null)return {};
 return{executionLocation:value.executionLocation,scopeDescription:value.scopeDescription??null,agreedAmount:value.agreedAmount??null,currencyCode:value.currencyCode??null};
}
