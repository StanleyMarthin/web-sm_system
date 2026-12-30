export class InventoryError extends Error {
  constructor(public readonly code:string,public readonly status=409){super(code);}
}
