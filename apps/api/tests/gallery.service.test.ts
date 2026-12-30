import type { AuthUser } from "@smsystem/contracts/auth";
import type {
  GalleryPhotoRecord,
  GalleryRecord,
  GalleryPhotoType,
  GalleryPhotoSource,
} from "@smsystem/contracts/gallery";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AuditService } from "@/services/audit/audit.service";
import type { WebSession } from "@/services/auth/session.service";
import { DefaultGalleryService, type GalleryUploadTicketProvider } from "@/services/gallery/gallery.service";
import { resetApiEnvForTests } from "@/config/env";
import type {
  GalleryPhotoContext,
  GalleryReferences,
  GalleryRepository,
} from "@/repositories/gallery/gallery.repo";

const sampleUser: AuthUser = {
  employeeId: "SM-03.003",
  fullName: "Rifki Arischandra",
  email: null,
  roleId: 20,
  roleName: "mis",
  divisionId: 3,
  divisionName: "MANAGEMENT INFORMATION SYSTEM",
  grade: "MIS",
  permissions: ["GALLERY_VIEW", "GALLERY_DOWNLOAD", "GALLERY_PHOTO_MANAGE"],
  scope: {
    canViewAllUnits: true,
    canViewAssignedUnits: false,
    divisionIds: [],
    managedDivisionIds: [],
    unitIds: [],
  },
};

const sampleSession: WebSession = {
  sessionId: "gallery-service-session-1",
  sessionKey: "session:gallery-service-1",
  employeeId: sampleUser.employeeId,
  refreshToken: "refresh-1",
  mobileSessionKey: "session:SM-03.003",
  deviceId: "web-device-1",
  user: sampleUser,
  createdAt: "2026-05-19T00:00:00.000Z",
};

const sampleContext: GalleryPhotoContext = {
  actualId: "ACT-1",
  planId: "PLAN-1",
  countdownId: "COUNT-1",
  carId: "CAR-1",
  unitName: "MB 500 SEL",
  divisionId: 12,
  divisionName: "INTERIOR",
  panelName: "Dashboard",
  partName: "Trim bawah dashboard",
  jobName: "Pasang ke unit",
  jobDescription: "Pasang trim bawah dashboard",
  employeeId: "SM-11.003",
  employeeName: "Asep",
  workDate: "2026-05-19",
  actualStatus: "onprogress",
  countdownStatus: "PROSES",
  submittedToLedger: false,
};

function installGalleryUploadEnv(): void {
  process.env.DB_HOST = "127.0.0.1";
  process.env.DB_PORT = "3306";
  process.env.DB_USER = "tester";
  process.env.DB_PASS = "tester";
  process.env.DB_NAME = "sms_db";
  process.env.REDIS_HOST = "127.0.0.1";
  process.env.REDIS_PORT = "6379";
  process.env.R2_PUBLIC_URL = "https://pub.example";
  process.env.SM_TEST_MEMORY_UPLOAD_TICKETS = "1";
  resetApiEnvForTests();
}

function clearGalleryUploadEnv(): void {
  delete process.env.DB_HOST;
  delete process.env.DB_PORT;
  delete process.env.DB_USER;
  delete process.env.DB_PASS;
  delete process.env.DB_NAME;
  delete process.env.REDIS_HOST;
  delete process.env.REDIS_PORT;
  delete process.env.R2_PUBLIC_URL;
  delete process.env.SM_TEST_MEMORY_UPLOAD_TICKETS;
  resetApiEnvForTests();
}

class InMemoryGalleryRepository implements GalleryRepository {
  context = { ...sampleContext };
  createdPayload: Record<string, unknown> | null = null;
  updatedPayload: Record<string, unknown> | null = null;
  deletedPhotoId: string | null = null;

  async listRows() {
    return {
      rows: [
        {
          actualId: "ACT-1",
          planId: "PLAN-1",
          countdownId: "COUNT-1",
          workDate: "2026-05-19",
          latestPhotoAt: "2026-05-19 09:00:00",
          carId: "CAR-1",
          unitName: "MB 500 SEL",
          customerName: "Mr. Silmy",
          divisionId: 12,
          divisionName: "INTERIOR",
          panelId: 55,
          panelName: "Dashboard",
          partName: "Trim bawah dashboard",
          jobTypeId: "JOB-1",
          jobName: "Pasang ke unit",
          jobDescription: "Pasang trim bawah dashboard",
          employeeId: "SM-11.003",
          employeeName: "Asep",
          actualStatus: "onprogress",
          countdownStatus: "PROSES",
          progressPercent: 45,
          photoCount: 2,
          beforeCount: 1,
          processCount: 1,
          afterCount: 0,
          defectCount: 0,
          submittedToLedger: false,
          canUploadPhotos: true,
          recordSource: "ACTUAL",
        } satisfies GalleryRecord,
      ],
      total: 1,
    };
  }

  async listReferences(): Promise<GalleryReferences> {
    return {
      units: [{ value: "CAR-1", label: "MB 500 SEL" }],
      divisions: [{ value: "12", label: "INTERIOR" }],
      panels: [{ value: "55", label: "Dashboard" }],
      statuses: [{ value: "onprogress", label: "Sedang dikerjakan" }],
    };
  }

  async getActualContext() {
    return this.context;
  }

  async listPlanContextsByPlanIds() {
    return [];
  }

  async findActualIdsByPlanIds() {
    return [];
  }

  async listPhotoUrlsByActualIds() {
    return [];
  }

  async listPhotosByActualId() {
    return [
      {
        photoId: "PHOTO-1",
        actualId: "ACT-1",
        photoType: "PROCESS",
        photoUrl: "https://pub.example/gallery/process-1.jpg",
        caption: null,
        source: "TEMP",
        uploadedBy: "SM-11.003",
        uploadedByName: "Asep",
        uploadedAt: "2026-05-19 09:00:00",
        canEdit: true,
        canDelete: true,
      } satisfies GalleryPhotoRecord,
    ];
  }

  async findPhotoById(): Promise<GalleryPhotoRecord> {
    return {
      photoId: "PHOTO-1",
      actualId: "ACT-1",
      photoType: "PROCESS" satisfies GalleryPhotoType,
      photoUrl: "https://pub.example/gallery/process-1.jpg",
      caption: null,
      source: "TEMP" satisfies GalleryPhotoSource,
      uploadedBy: "SM-11.003",
      uploadedByName: "Asep",
      uploadedAt: "2026-05-19 09:00:00",
      canEdit: true,
      canDelete: true,
    };
  }

  async createPhoto(
    input: {
      actualId: string;
      photoType: GalleryPhotoType;
      photoUrl: string;
      caption?: string | null;
      uploadedBy: string;
      uploadedByName: string;
    },
  ): Promise<GalleryPhotoRecord> {
    this.createdPayload = input;
    return {
      photoId: "PHOTO-2",
      actualId: input.actualId,
      photoType: input.photoType,
      photoUrl: input.photoUrl,
      caption: input.caption ?? null,
      source: "TEMP",
      uploadedBy: input.uploadedBy,
      uploadedByName: "Rifki Arischandra",
      uploadedAt: "2026-05-19 10:00:00",
      canEdit: true,
      canDelete: true,
    };
  }

  async updatePhoto(
    photoId: string,
    input: {
      photoType?: GalleryPhotoType;
      photoUrl?: string;
      caption?: string | null;
    },
  ): Promise<GalleryPhotoRecord> {
    this.updatedPayload = { photoId, ...input };
    return {
      photoId,
      actualId: "ACT-1",
      photoType: input.photoType ?? "PROCESS",
      photoUrl: input.photoUrl ?? "https://pub.example/gallery/process-2.jpg",
      caption: input.caption ?? null,
      source: "TEMP",
      uploadedBy: "SM-03.003",
      uploadedByName: "Rifki Arischandra",
      uploadedAt: "2026-05-19 10:30:00",
      canEdit: true,
      canDelete: true,
    };
  }

  async deletePhoto(photoId: string) {
    this.deletedPhotoId = photoId;
  }
}

describe("DefaultGalleryService", () => {
  test("uploads exact bytes through trusted storage ticket and preserves attachment nonce", async () => {
    installGalleryUploadEnv();
    const originalFetch = global.fetch;
    const repository = new InMemoryGalleryRepository();
    let forwarded: { url: string; init?: RequestInit } | null = null;
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => { forwarded = { url: String(url), init }; return new Response(null, { status: 200 }); }) as typeof fetch;
    const service = new DefaultGalleryService(repository, { async createTicket(input) { return { uploadUrl: "https://signed.example/trusted", publicUrl: `https://pub.example/${input.objectKey}`, objectKey: input.objectKey }; } }, { async log() {} });
    const bytes = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
    const input = { actualId: "ACT-1", photoType: "PROCESS" as const, filename: "test.png", contentType: "image/png", bytes };
    try {
      const result = await service.uploadFile(sampleSession, input);
      expect(forwarded!.url).toBe("https://signed.example/trusted");
      expect(forwarded!.init?.method).toBe("PUT");
      expect(forwarded!.init?.headers).toEqual({ "Content-Type": "image/png" });
      expect(forwarded!.init?.body).toEqual(bytes);
      expect(forwarded!.init?.redirect).toBe("error");
      expect((await service.createPhoto(sampleSession, { actualId: "ACT-1", photoType: "PROCESS", photoUrl: result.publicUrl })).photoId).toBe("PHOTO-2");
      global.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;
      await expect(service.uploadFile(sampleSession, input)).rejects.toThrow("GALLERY_UPLOAD_FAILED");
      await expect(service.uploadFile(sampleSession, { ...input, bytes: new Uint8Array([1,2,3]) })).rejects.toThrow("INVALID_IMAGE_BYTES");
      repository.context.submittedToLedger = true;
      await expect(service.uploadFile(sampleSession, input)).rejects.toThrow("PHOTO_MUTATION_LOCKED");
      repository.context.submittedToLedger = false;
      const missing: GalleryRepository = { ...repository, getActualContext: async () => null } as unknown as GalleryRepository;
      const scopedService = new DefaultGalleryService(missing, { async createTicket() { throw new Error("must not upload missing actual"); } }, { async log() {} });
      await expect(scopedService.uploadFile(sampleSession, input)).rejects.toThrow("ACTUAL_NOT_FOUND");
    } finally { global.fetch = originalFetch; }
  });
  beforeEach(() => {
    installGalleryUploadEnv();
  });

  afterEach(() => {
    clearGalleryUploadEnv();
  });

  test("builds list result and creates upload ticket with sanitized key", async () => {
    const repository = new InMemoryGalleryRepository();
    const service = new DefaultGalleryService(
      repository,
      {
        async createTicket(input) {
          return {
            uploadUrl: "https://signed.example/upload",
            publicUrl: `https://pub.example/${input.objectKey}`,
            objectKey: input.objectKey,
          };
        },
      } satisfies GalleryUploadTicketProvider,
      {
        async log() {
          return;
        },
      } satisfies AuditService,
      { async listByCoreIds() { return []; }, async listByDate() { return []; }, async getByPlanId() { return null; } },
    );

    const list = await service.listGallery(sampleSession, {
      page: 1,
      limit: 25,
      search: "",
      sortBy: "latestPhotoAt",
      sortDirection: "desc",
      view: null,
      filters: [],
      date: "2026-05-19",
      unitId: null,
      divisionId: null,
      panelId: null,
      status: null,
      part: "",
      jobSearch: "",
    });

    expect(list.data[0]?.actualId).toBe("ACT-1");
    expect(list.references.units[0]?.value).toBe("CAR-1");

    const ticket = await service.createUploadTicket(sampleSession, {
      actualId: "ACT-1",
      photoType: "PROCESS",
      filename: "foto proses 1.jpg",
      contentType: "image/jpeg",
      contentLength: 1024,
    });

    expect(ticket.publicUrl).toContain("MB 500 SEL");
    expect(ticket.objectKey).toContain("INTERIOR");
    expect(ticket.objectKey).toContain("_pro");
  });

  test("creates, updates, and deletes temp photos only", async () => {
    const repository = new InMemoryGalleryRepository();
    const service = new DefaultGalleryService(
      repository,
      {
        async createTicket(input) {
          return {
            uploadUrl: "https://signed.example/upload",
            publicUrl: `https://pub.example/${input.objectKey}`,
            objectKey: input.objectKey,
          };
        },
      } satisfies GalleryUploadTicketProvider,
      {
        async log() {
          return;
        },
      } satisfies AuditService,
    );

    const createTicket = await service.createUploadTicket(sampleSession, {
      actualId: "ACT-1",
      photoType: "AFTER",
      filename: "after.jpg",
      contentType: "image/jpeg",
      contentLength: 1024,
    });
    const created = await service.createPhoto(sampleSession, {
      actualId: "ACT-1",
      photoType: "AFTER",
      photoUrl: createTicket.publicUrl,
      caption: "Hasil akhir",
    });

    expect(created.photoId).toBe("PHOTO-2");
    expect(repository.createdPayload).toMatchObject({
      actualId: "ACT-1",
      photoType: "AFTER",
      uploadedBy: "SM-03.003",
    });

    const updateTicket = await service.createUploadTicket(sampleSession, {
      actualId: "ACT-1",
      photoType: "PROCESS",
      filename: "process.jpg",
      contentType: "image/jpeg",
      contentLength: 1024,
    });
    const updated = await service.updatePhoto(sampleSession, "PHOTO-1", {
      photoType: "PROCESS",
      photoUrl: updateTicket.publicUrl,
      caption: "Foto diganti",
    });

    expect(updated.photoId).toBe("PHOTO-1");
    expect(repository.updatedPayload).toMatchObject({
      photoId: "PHOTO-1",
      photoUrl: updateTicket.publicUrl,
    });

    const deleted = await service.deletePhoto(sampleSession, "PHOTO-1");
    expect(deleted.photoId).toBe("PHOTO-1");
    expect(repository.deletedPhotoId).toBe("PHOTO-1");
  });

  test("uploads MP4 and accepts only Google Drive external links", async () => {
    const repository = new InMemoryGalleryRepository();
    const service = new DefaultGalleryService(
      repository,
      {
        async createTicket(input) {
          return {
            uploadUrl: "https://signed.example/upload",
            publicUrl: `https://pub.example/${input.objectKey}`,
            objectKey: input.objectKey,
          };
        },
      },
      { async log() {} },
    );

    const ticket = await service.createUploadTicket(sampleSession, {
      actualId: "ACT-1",
      photoType: "PROCESS",
      filename: "proses.mp4",
      contentType: "video/mp4",
      contentLength: 20 * 1024 * 1024,
    });
    expect(ticket.objectKey).toEndWith(".mp4");

    const linked = await service.createPhoto(sampleSession, {
      actualId: "ACT-1",
      photoType: "PROCESS",
      photoUrl: "https://drive.google.com/file/d/abc/view",
      caption: "Video pengerjaan",
    });
    expect(linked.photoUrl).toContain("drive.google.com");

    await expect(service.createPhoto(sampleSession, {
      actualId: "ACT-1",
      photoType: "PROCESS",
      photoUrl: "https://example.com/file.mp4",
      caption: null,
    })).rejects.toThrow("INVALID_EXTERNAL_MEDIA_URL");
  });

  test("rejects changes to leftover TEMP photos after the actual becomes final", async () => {
    const repository = new InMemoryGalleryRepository();
    repository.context.submittedToLedger = true;
    const service = new DefaultGalleryService(repository, {
      async createTicket() { throw new Error("must not upload"); },
    }, { async log() { throw new Error("must not audit a rejected mutation"); } });

    await expect(service.updatePhoto(sampleSession, "PHOTO-1", { caption: "changed" }))
      .rejects.toThrow("PHOTO_MUTATION_LOCKED");
    await expect(service.deletePhoto(sampleSession, "PHOTO-1"))
      .rejects.toThrow("PHOTO_MUTATION_LOCKED");
    expect(repository.updatedPayload).toBeNull();
    expect(repository.deletedPhotoId).toBeNull();
  });
});
