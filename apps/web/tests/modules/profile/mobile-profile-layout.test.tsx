import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { AuthUser } from "@smsystem/contracts/auth";
import { ProfileShell } from "../../../modules/profile/components/profile-shell";

const user={employeeId:"SYN-PROFILE",fullName:"Pengguna Profil Sintetis",divisionName:"INTERIOR",grade:"ANGGOTA",email:"synthetic@example.invalid"} as AuthUser;
const router={back(){},forward(){},refresh(){},push(){},replace(){},prefetch(){},bfcacheId:"synthetic"};
function render(mobileView?:"overview"|"edit"|"password") {
 return renderToStaticMarkup(<AppRouterContext.Provider value={router}><ProfileShell user={user} mobileView={mobileView} /></AppRouterContext.Provider>);
}
test("mobile overview shows identity once and links to separate forms",()=>{
 const html=render("overview");
 for(const value of [user.fullName,user.employeeId,user.divisionName!,user.grade!])expect(html.split(value)).toHaveLength(2);
 expect(html).toContain('href="/mobile/profile?section=edit"');
 expect(html).toContain('href="/mobile/profile?section=password"');
 expect(html).not.toContain("My Profile");expect(html).not.toContain("<form");
});
test("mobile edit contains only the photo and email form",()=>{
 const html=render("edit");
 expect(html).toContain("Ganti foto profil");expect(html).toContain('id="profile-email"');
 expect(html).not.toContain(user.employeeId);expect(html).not.toContain("profile-currentPassword");
 expect(html).not.toContain("Informasi Karyawan");
});
test("mobile password opens all three fields without repeating profile data",()=>{
 const html=render("password");
 for(const field of ["currentPassword","newPassword","confirmPassword"])expect(html).toContain(`id="profile-${field}"`);
 expect(html.match(/type="password"/g)).toHaveLength(3);
 expect(html).not.toContain(user.fullName);expect(html).not.toContain(user.employeeId);expect(html).not.toContain('type="file"');
});
test("desktop profile retains its existing summary and forms",()=>{
 const html=render();expect(html).toContain("My Profile");expect(html).toContain("Informasi Karyawan");expect(html).toContain("Informasi Kontak");
});
