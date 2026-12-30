import * as http from "node:http";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/database/prisma.service";

const describePostgres = process.env.ACTIV_PG_TEST_MARKER ? describe : describe.skip;

describePostgres("platform fee authenticated HTTP authorization", () => {
  let moduleRef: any;
  let app: any;
  let prisma: PrismaService;
  let address: { port: number };
  let adminToken: string;
  let userToken: string;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDirectUrl = process.env.DIRECT_URL;
  const ids = { admin: randomUUID(), user: randomUUID(), sessionAdmin: randomUUID(), sessionUser: randomUUID(), partner: randomUUID(), venue: randomUUID() };

  const request = (method: string, path: string, body?: unknown, token?: string) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request({ hostname: "127.0.0.1", port: address.port, path, method, headers: {
        ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      }}, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { text += chunk; });
        res.on("end", () => { try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }); } catch { resolve({ status: res.statusCode ?? 0, body: text }); } });
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });

  const fee = (rateBps: number, reason: string) => ({ rateBps, effectiveFrom: new Date(Date.now() - 1000).toISOString(), reason });

  beforeAll(async () => {
    const url = new URL(process.env.ACTIV_PG_TEST_URL ?? "");
    if (url.hostname !== "127.0.0.1" || url.pathname !== `/${process.env.ACTIV_PG_EXPECTED_DATABASE ?? "activ_integration_test"}` || !process.env.ACTIV_PG_TEST_MARKER) throw new Error("Isolated test database required");
    process.env.DATABASE_URL = url.toString();
    process.env.DIRECT_URL = url.toString();
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api/v1");
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    const server = app.getHttpServer();
    await new Promise<void>((resolve, reject) => { server.listen(0, "127.0.0.1", () => resolve()); server.once("error", reject); });
    address = server.address() as { port: number };
    prisma = moduleRef.get(PrismaService);
    await prisma.user.createMany({ data: [
      { id: ids.admin, phoneE164: `+919${ids.admin.replace(/\D/g, "").slice(0, 9).padEnd(9, "1")}`, isAdmin: true },
      { id: ids.user, phoneE164: `+918${ids.user.replace(/\D/g, "").slice(0, 9).padEnd(9, "2")}` },
    ] });
    await prisma.partner.create({ data: { id: ids.partner, legalName: `HTTP fee partner ${ids.partner}`, status: "ACTIVE" } });
    await prisma.venue.create({ data: { id: ids.venue, partnerId: ids.partner, name: "HTTP fee venue", cityCode: "http-fee-city", latitude: 1, longitude: 1, status: "PUBLISHED", policyVersion: "http" } });
    await prisma.session.createMany({ data: [
      { id: ids.sessionAdmin, userId: ids.admin, tokenHash: `http-admin-${ids.admin}`, expiresAt: new Date(Date.now() + 3600000) },
      { id: ids.sessionUser, userId: ids.user, tokenHash: `http-user-${ids.user}`, expiresAt: new Date(Date.now() + 3600000) },
    ] });
    const jwt = moduleRef.get(JwtService);
    adminToken = await jwt.signAsync({ sub: ids.admin, sessionId: ids.sessionAdmin, authzVersion: 1, roles: ["USER", "ADMIN"] });
    userToken = await jwt.signAsync({ sub: ids.user, sessionId: ids.sessionUser, authzVersion: 1, roles: ["USER"] });
  });

  afterAll(async () => {
    await prisma?.$executeRawUnsafe(`DELETE FROM financial_policy_revisions WHERE venue_id = $1::uuid`, ids.venue).catch(() => undefined);
    await prisma?.venue.delete({ where: { id: ids.venue } }).catch(() => undefined);
    await prisma?.partner.delete({ where: { id: ids.partner } }).catch(() => undefined);
    await prisma?.session.deleteMany({ where: { id: { in: [ids.sessionAdmin, ids.sessionUser] } } }).catch(() => undefined);
    await prisma?.user.deleteMany({ where: { id: { in: [ids.admin, ids.user] } } }).catch(() => undefined);
    await app?.close();
    await moduleRef?.close();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDirectUrl === undefined) delete process.env.DIRECT_URL; else process.env.DIRECT_URL = originalDirectUrl;
  });

  it("publishes, previews, lists history, resets and accepts explicit zero through HTTP", async () => {
    const published = await request("POST", `/api/v1/admin/platform-fees/venues/${ids.venue}`, fee(200, "HTTP platform fee"), adminToken);
    expect(published.status).toBe(201);
    const revisionId = published.body.data.id;
    expect(published.body.data.rateBps).toBe(200);
    const preview = await request("GET", `/api/v1/admin/platform-fees/venues/${ids.venue}/preview`, undefined, adminToken);
    expect(preview.status).toBe(200);
    expect(preview.body.data.customerPlatformFee.id).toBe(revisionId);
    const history = await request("GET", `/api/v1/admin/platform-fees/venues/${ids.venue}/history`, undefined, adminToken);
    expect(history.status).toBe(200);
    expect(history.body.data.some((row: any) => row.id === revisionId)).toBe(true);
    const zero = await request("POST", `/api/v1/admin/platform-fees/venues/${ids.venue}`, fee(0, "HTTP explicit zero"), adminToken);
    expect(zero.status).toBe(201);
    const reset = await request("DELETE", `/api/v1/admin/platform-fees/venues/${ids.venue}/current`, { mode: "all", reason: "HTTP reset" }, adminToken);
    expect(reset.status).toBe(200);
  });

  it("rejects unauthenticated, unauthorized, partner-commission, activity and revision-id mutations", async () => {
    const before = await prisma.financialPolicyRevision.count({ where: { venueId: ids.venue } });
    const path = `/api/v1/admin/platform-fees/venues/${ids.venue}`;
    expect((await request("POST", path, fee(500, "unauth"))).status).toBe(401);
    expect((await request("POST", path, fee(500, "user"), userToken)).status).toBe(403);
    expect((await request("POST", path, { ...fee(500, "partner commission"), policyType: "PARTNER_COMMISSION" }, adminToken)).status).toBe(400);
    expect((await request("POST", path, { ...fee(500, "activity fee"), activityId: randomUUID() }, adminToken)).status).toBe(400);
    expect((await request("POST", path, { ...fee(500, "revision manipulation"), id: randomUUID() }, adminToken)).status).toBe(400);
    expect(await prisma.financialPolicyRevision.count({ where: { venueId: ids.venue } })).toBe(before);
  });
});
