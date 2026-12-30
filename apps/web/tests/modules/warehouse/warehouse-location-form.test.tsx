import {expect,test} from "bun:test";
import {renderToStaticMarkup} from "react-dom/server";
import {WarehouseLocationForm} from "@/modules/warehouse/components/forms/warehouse-location-form";

test("location form reuses canonical warehouse names and retains an inactive saved selection",()=>{
 const html=renderToStaticMarkup(<WarehouseLocationForm initialValues={{storageLocationId:42,warehouseId:8,warehouseName:"Gudang Restore",locationType:"GUDANG",label:"Rak A",isActive:true}} warehouses={[{value:"7",label:"Gudang Tools"}]} isPending={false} onSubmit={()=>{}}/>);
 expect(html).toContain('aria-label="Gudang"');expect(html).toContain("Gudang Restore (nonaktif)");
 const active=renderToStaticMarkup(<WarehouseLocationForm initialValues={{storageLocationId:42,warehouseId:7,locationType:"GUDANG",label:"Rak A",isActive:true}} warehouses={[{value:"7",label:"Gudang Tools"}]} isPending={false} onSubmit={()=>{}}/>);
 expect(active).toContain("Gudang Tools");
 expect(html).toContain("Ambalan");expect(html).toContain("min-h-11");
});

test("empty warehouse master remains an explicit unassigned location rather than a fabricated warehouse",()=>{
 const html=renderToStaticMarkup(<WarehouseLocationForm isPending={false} onSubmit={()=>{}}/>);
 expect(html).toContain("Belum ditentukan");expect(html).toContain("Belum ada gudang aktif yang dapat dipilih.");
 expect(html).not.toContain("Gudang Restore");
});
