import { describe,it,expect } from "bun:test";
import { purchaseCommandSchema } from "@smsystem/contracts/purchase";
import { assertPurchasePermission,inspectionQuantities,sumQuantities,assertQuantityWithin,purchaseCommandPermission } from "@/services/purchase/purchase-policy";
import { compatibilityDecimal } from "@/services/purchase/request-validation";

describe("Purchase exact quantity and authorization boundaries",()=>{
  it("sums quantities beyond binary floating point precision",()=>expect(sumQuantities(["999999999999.000001","0.999998"])).toBe("999999999999.999999"));
  it("rejects overfulfillment at one millionth",()=>expect(()=>assertQuantityWithin("1.000001","1.000000","EXCEEDED")).toThrow("EXCEEDED"));
  it("accepts partial QC and rejects zero/overlapping dispositions",()=>{
    expect(inspectionQuantities("0.100001","0.899999","1")).toBe("1.000000");
    expect(()=>inspectionQuantities("0","0","1")).toThrow("QC_QUANTITY_EXCEEDED");
    expect(()=>inspectionQuantities("0.100001","0.900000","1")).toThrow("QC_QUANTITY_EXCEEDED");
  });
  it("responsibility assignment is not an access restriction",()=>{
    expect(assertPurchasePermission(["PURCHASE_SOURCE"],purchaseCommandPermission["sourcing.record"])).toBe(undefined);
    expect(()=>assertPurchasePermission(["PURCHASE_VIEW"],purchaseCommandPermission["sourcing.record"])).toThrow("FORBIDDEN");
    expect(purchaseCommandPermission["receipt.inspect"]).toBe("QC_SUBMIT");
    expect(purchaseCommandPermission["wov.inspect"]).toBe("QC_SUBMIT");
    expect(purchaseCommandPermission["receipt.correct-inspection"]).toBe("QC_VALIDATE");
    expect(purchaseCommandPermission["wov.correct-inspection"]).toBe("QC_VALIDATE");
  });
  it("requires two stable operation identities and decimal strings",()=>{
    const valid={type:"order.create",operationKey:"request-123",businessEventKey:"business-123",vendorId:"v",currency:"IDR",method:"EMERGENCY",items:[{itemId:"i",qty:"0.100001",unitPrice:"100.00",uom:"PCS"}]};
    expect(purchaseCommandSchema.safeParse(valid).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...valid,businessEventKey:undefined}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...valid,items:[{...valid.items[0],qty:0.1}]}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...valid,actorId:"spoof"}).success).toBe(false);
  });
  it("legacy quantity conversion rejects silent precision truncation",()=>{
    expect(compatibilityDecimal(0.100001)).toBe("0.100001");
    expect(()=>compatibilityDecimal(0.0000001)).toThrow();
    expect(()=>compatibilityDecimal(1.2345678)).toThrow();
  });
  it("assignment preserves legacy PR input and requires exactly one canonical PR or WOV target",()=>{
    const common={type:"assignment.set",operationKey:"assignment-operation",businessEventKey:"assignment-business",employeeId:"employee",role:"HUNTER"};
    expect(purchaseCommandSchema.safeParse({...common,prItemId:"pr-item"}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...common,wovId:"canonical-wov"}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse(common).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...common,prItemId:"pr-item",wovId:"canonical-wov"}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...common,wovId:"canonical-wov",actorId:"forged"}).success).toBe(false);
    expect(purchaseCommandPermission["assignment.set"]).toBe("PURCHASE_ASSIGN");
  });
  it("sourcing retains unavailable and unknown-price evidence without a fabricated vendor, quantity or price",()=>{
    const base={type:"sourcing.record",operationKey:"sourcing-operation",businessEventKey:"sourcing-business",prItemId:"pr-item",availability:"UNAVAILABLE",notes:"Belum ditemukan vendor yang menyediakan barang ini."};
    expect(purchaseCommandSchema.safeParse(base).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,vendorId:null,qty:null,unitPrice:null,currency:null}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,unitPrice:"0"}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,notes:null}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,qty:"0"}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,quotationId:"quote"}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,vendorId:"vendor",unitPrice:"0.123456",currency:"IDR"}).success).toBe(true);
  });
  it("shipment accepts optional geography but never a caller-selected revision or injected actor",()=>{
    const base={type:"shipment.create",operationKey:"shipment-operation",businessEventKey:"shipment-business",carrierName:"Ekspedisi sintetis",trackingNumber:"TRACK-1",origin:"Jakarta",destination:"Workshop",items:[{poItemId:"po-line",qty:"1"}]};
    expect(purchaseCommandSchema.safeParse(base).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,origin:"x".repeat(256)}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,items:[{...base.items[0],poRevisionItemId:"forged-revision"}]}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,userId:"forged"}).success).toBe(false);
  });
  it("shipment preserves omitted ETD for legacy operation hashes and accepts nullable estimates",()=>{
    const base={type:"shipment.create",operationKey:"shipment-operation",businessEventKey:"shipment-business",carrierName:"Ekspedisi sintetis",trackingNumber:"TRACK-1",items:[{poItemId:"po-line",qty:"1"}]};
    const legacy=purchaseCommandSchema.parse(base);
    expect(Object.hasOwn(legacy,"estimatedDeparture")).toBe(false);
    expect("estimatedArrival" in legacy&&legacy.estimatedArrival).toBe(null);
    expect(purchaseCommandSchema.safeParse({...base,estimatedDeparture:null,estimatedArrival:null}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,estimatedDeparture:"2026-12-10"}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,estimatedArrival:"2026-12-10"}).success).toBe(true);
  });
  it("shipment allows unknown tracking without changing legacy payloads and accepts the physical model length",()=>{
    const base={type:"shipment.create",operationKey:"shipment-operation",businessEventKey:"shipment-business",carrierName:"Ekspedisi sintetis",items:[{poItemId:"po-line",qty:"1"}]};
    const omitted=purchaseCommandSchema.parse(base);
    expect(Object.hasOwn(omitted,"trackingNumber")).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,trackingNumber:null}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,trackingNumber:"T".repeat(101)}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,trackingNumber:"T".repeat(150)}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,trackingNumber:"T".repeat(151)}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,trackingNumber:"  "}).success).toBe(false);
    const legacy={...base,trackingNumber:"TRACK-1"};
    expect(purchaseCommandSchema.parse(legacy)).toEqual({...legacy,estimatedArrival:null});
  });
  it("shipment requires real calendar estimates and departure no later than arrival",()=>{
    const base={type:"shipment.create",operationKey:"shipment-operation",businessEventKey:"shipment-business",carrierName:"Ekspedisi sintetis",trackingNumber:"TRACK-1",items:[{poItemId:"po-line",qty:"1"}],estimatedDeparture:"2028-02-29",estimatedArrival:"2028-03-01"};
    expect(purchaseCommandSchema.safeParse(base).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,estimatedArrival:base.estimatedDeparture}).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,estimatedDeparture:"2028-03-02"}).success).toBe(false);
    for(const invalid of ["2026-02-29","2026-02-30","2026-13-01","10-12-2026","2026-12-10T00:00:00Z",""]){
      expect(purchaseCommandSchema.safeParse({...base,estimatedDeparture:invalid}).success).toBe(false);
      expect(purchaseCommandSchema.safeParse({...base,estimatedArrival:invalid}).success).toBe(false);
    }
  });
  it("assignment period accepts bounded optional reason and previous result without changing authority",()=>{
    const base={type:"assignment.set",operationKey:"assignment-operation",businessEventKey:"assignment-business",prItemId:"pr-item",employeeId:"employee",role:"HUNTER",assignmentReason:"Beralih PIC karena jadwal tugas.",completionResult:"Pencarian awal sudah dicatat."};
    expect(purchaseCommandSchema.safeParse(base).success).toBe(true);
    expect(purchaseCommandSchema.safeParse({...base,completionResult:"x".repeat(2001)}).success).toBe(false);
    expect(purchaseCommandSchema.safeParse({...base,assignedBy:"forged"}).success).toBe(false);
  });
});


it("receipt time override requires a reason and preserves the omitted legacy payload",()=>{
 const legacy={type:"receipt.create",operationKey:"receipt-time-operation",businessEventKey:"receipt-time-event",poId:"po",items:[{poItemId:"line",qty:"1.000001",locationId:1,ownerPartyId:"owner",conditionCode:"GOOD"}]};
 const parsed=JSON.parse(JSON.stringify(purchaseCommandSchema.parse(legacy)));
 expect(parsed).toEqual({...legacy,items:[{...legacy.items[0],custodianPartyId:null}]});
 const explicit={...legacy,occurredAt:"2026-12-04T08:30:00.000Z",reason:"Barang tiba sebelum waktu pencatatan."};
 expect(purchaseCommandSchema.parse(explicit)).toMatchObject({occurredAt:explicit.occurredAt,reason:explicit.reason});
 expect(purchaseCommandSchema.safeParse({...explicit,reason:undefined}).success).toBe(false);
 expect(purchaseCommandSchema.safeParse({...explicit,reason:"   "}).success).toBe(false);
 expect(purchaseCommandSchema.safeParse({...explicit,reason:"x".repeat(2001)}).success).toBe(false);
 expect(purchaseCommandSchema.safeParse({...explicit,occurredAt:"2026-02-30T08:00:00Z"}).success).toBe(false);
});
