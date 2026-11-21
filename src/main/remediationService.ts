import crypto from 'crypto';
import fs from 'fs-extra';
import path from 'path';
import { getDB, getDBPath } from '../db/database';
import * as C from '../contracts/remediation';
import { AppError, ErrorCode } from './ipcWrapper';
function fail(message: string): never {
    throw new AppError(ErrorCode.INVALID_PARAMS, message);
}
function company(companyId: string) {
    if (!companyId || !getDB().prepare('SELECT 1 FROM companies WHERE id=?').get(companyId))
        fail('企业与数据库不匹配');
}
function parse<T>(schema: {
    parse: (v: unknown) => T;
}, v: unknown): T {
    return schema.parse(v);
}
function tx<T>(fn: () => T): T {
    return getDB().transaction(fn)();
}
export function getRiskCompanyProfile(cid: string): C.RiskCompanyProfile {
    company(cid);
    const c: any = getDB().prepare('SELECT * FROM companies WHERE id=?').get(cid);
    const r: any = getDB().prepare('SELECT profile_json FROM risk_company_profiles WHERE company_id=?').get(cid);
    return {
        ...(r ? JSON.parse(r.profile_json) : {
            id: cid,
            scale: c.scale || '',
            processDesc: '',
            specialEquipment: [],
            chemicals: [],
            riskTags: []
        }),
        id: cid,
        name: c.name,
        industry: c.industry || ''
    };
}
export function saveRiskCompanyProfile(cid: string, raw: C.RiskCompanyProfile) {
    const p = parse(C.riskCompanyProfileSchema, raw);
    return tx(() => {
        company(cid);
        if (p.id !== cid)
            fail('不能保存其他企业画像');
        getDB().prepare('INSERT INTO risk_company_profiles VALUES(?,?) ON CONFLICT(company_id) DO UPDATE SET profile_json=excluded.profile_json').run(cid, JSON.stringify(p));
        return getRiskCompanyProfile(cid);
    });
}
export function recordInspection(cid: string, raw: C.RecordInspectionInput): C.InspectionExecution {
    const p = parse(C.recordInspectionInputSchema, raw);
    return tx(() => {
        company(cid);
        const row: any = getDB().prepare('SELECT i.*,r.company_id AS risk_company FROM dp_inspection_items i JOIN dp_risk_items r ON r.id=i.risk_item_id WHERE i.id=? AND CAST(i.company_id AS TEXT)=? AND CAST(r.company_id AS TEXT)=?').get(p.inspectionItemId, cid, cid);
        if (!row)
            fail('检查项不存在或不属于当前企业');
        const e: C.InspectionExecution = {
            ...p,
            id: crypto.randomUUID(),
            companyId: cid,
            inspectedAt: p.inspectedAt || Date.now(),
            sourceSnapshot: {
                title: row.content,
                content: row.standard
            }
        };
        getDB().prepare('INSERT INTO inspection_executions VALUES(?,?,?,?)').run(e.id, cid, JSON.stringify(e), e.inspectedAt);
        return e;
    });
}
export function listInspectionExecutions(cid: string): C.InspectionExecution[] {
    company(cid);
    return getDB().prepare('SELECT payload FROM inspection_executions WHERE company_id=? ORDER BY created_at DESC LIMIT 1000').all(cid).map((r: any) => JSON.parse(r.payload));
}
export function getRemediation(cid: string, id: string): C.RemediationOrder {
    company(cid);
    const r: any = getDB().prepare('SELECT payload FROM remediation_orders WHERE id=? AND company_id=?').get(id, cid);
    if (!r)
        fail('整改工单不存在');
    return {
        ...JSON.parse(r.payload),
        events: getDB().prepare('SELECT payload FROM remediation_events WHERE order_id=? ORDER BY rowid').all(id).map((e: any) => JSON.parse(e.payload)),
        evidence: getDB().prepare('SELECT payload FROM remediation_evidence WHERE order_id=? AND removed_at IS NULL ORDER BY rowid').all(id).map((e: any) => JSON.parse(e.payload))
    };
}
export function listRemediations(cid: string): C.RemediationOrder[] {
    company(cid);
    return getDB().prepare('SELECT id FROM remediation_orders WHERE company_id=? ORDER BY updated_at DESC LIMIT 1000').all(cid).map((r: any) => getRemediation(cid, r.id));
}
export function listRemediationOrderSummaries(cid: string): C.RemediationOrderSummary[] {
    company(cid);
    return getDB().prepare(`
        SELECT id, status, revision, json_extract(payload, '$.title') AS title,
            json_extract(payload, '$.responsiblePerson') AS responsiblePerson,
            json_extract(payload, '$.deadline') AS deadline
        FROM remediation_orders WHERE company_id = ? ORDER BY updated_at DESC
    `).all(cid) as C.RemediationOrderSummary[];
}
function event(o: C.RemediationOrder, actor: string, action: string, note: string, from: C.RemediationStatus | null) {
    const e: C.RemediationEvent = {
        id: crypto.randomUUID(),
        actor,
        action,
        note,
        fromStatus: from,
        toStatus: o.status,
        createdAt: Date.now()
    };
    getDB().prepare('INSERT INTO remediation_events VALUES(?,?,?)').run(e.id, o.id, JSON.stringify(e));
}
function persist(o: C.RemediationOrder) {
    const { events, evidence, ...p } = o;
    getDB().prepare('UPDATE remediation_orders SET status=?,revision=?,payload=?,updated_at=? WHERE id=? AND company_id=?').run(o.status, o.revision, JSON.stringify(p), o.updatedAt, o.id, o.companyId);
}
function revision(o: C.RemediationOrder, r: number) {
    if (o.revision !== r)
        fail('工单已更新，请刷新后重试');
}
export function createRemediation(cid: string, raw: C.CreateRemediationInput): C.RemediationOrder {
    const p = parse(C.createRemediationInputSchema, raw);
    return tx(() => {
        company(cid);
        const req: any = getDB().prepare('SELECT * FROM remediation_requests WHERE company_id=? AND request_id=?').get(cid, p.requestId);
        if (req) {
            if (req.input_json !== JSON.stringify(p))
                fail('requestId 已用于不同请求');
            return getRemediation(cid, req.order_id);
        }
        let snapshot: C.SourceSnapshot;
        if (p.sourceKind === 'article') {
            const a: any = getDB().prepare('SELECT * FROM articles WHERE id=?').get(p.sourceId);
            if (!a || a.is_compliant !== 0)
                fail('来源条款不存在或未判为不合规');
            snapshot = {
                title: a.title || a.article_number,
                content: a.content
            };
        }
        else {
            const r: any = getDB().prepare('SELECT payload FROM inspection_executions WHERE id=? AND company_id=?').get(p.sourceId, cid);
            if (!r)
                fail('检查执行不存在');
            const e: C.InspectionExecution = JSON.parse(r.payload);
            if (e.result !== 'issue')
                fail('检查执行没有发现问题');
            snapshot = {
                ...e.sourceSnapshot,
                content: e.sourceSnapshot.content + '\n发现：' + e.note
            };
        }
        const active: any = getDB().prepare("SELECT id FROM remediation_orders WHERE company_id=? AND source_kind=? AND source_id=? AND status!='closed'").get(cid, p.sourceKind, p.sourceId);
        let orderId = active?.id;
        if (!orderId) {
            const now = Date.now();
            const { requestId, actor, ...fields } = p;
            const o: C.RemediationOrder = {
                ...fields,
                id: crypto.randomUUID(),
                companyId: cid,
                sourceSnapshot: snapshot,
                status: 'open',
                revision: 1,
                createdAt: now,
                updatedAt: now,
                events: [],
                evidence: []
            };
            orderId = o.id;
            getDB().prepare('INSERT INTO remediation_orders VALUES(?,?,?,?,?,?,?,?)').run(o.id, cid, o.sourceKind, o.sourceId, o.status, o.revision, JSON.stringify(o), now);
            event(o, actor, 'create', '', null);
        }
        getDB().prepare('INSERT INTO remediation_requests VALUES(?,?,?,?)').run(cid, p.requestId, orderId, JSON.stringify(p));
        return getRemediation(cid, orderId);
    });
}
function asset(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id))
        fail('附件ID无效');
    const root = fs.realpathSync(getDBPath());
    const dir = path.join(root, 'evidence');
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())
        fail('附件目录不能是链接');
    fs.ensureDirSync(dir);
    const sub = path.join(dir, 'remediation');
    if (fs.existsSync(sub) && fs.lstatSync(sub).isSymbolicLink())
        fail('附件目录不能是链接');
    fs.ensureDirSync(sub);
    const file = path.join(sub, id);
    if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()))
        fail('附件文件无效');
    return file;
}
function verified(e: C.RemediationEvidence) {
    const file = asset(e.id);
    if (!fs.existsSync(file))
        fail('附件文件缺失');
    const b = fs.readFileSync(file);
    if (b.length !== e.byteSize || crypto.createHash('sha256').update(b).digest('hex') !== e.sha256)
        fail('附件校验失败');
    return b;
}
export function transitionRemediation(cid: string, raw: C.TransitionRemediationInput) {
    const p = parse(C.transitionRemediationInputSchema, raw);
    return tx(() => {
        const o = getRemediation(cid, p.id);
        revision(o, p.expectedRevision);
        const allowed = {
            start: 'open',
            submit: 'in_progress',
            close: 'pending_review',
            return: 'pending_review'
        };
        if (o.status !== allowed[p.action])
            fail('当前状态不允许此操作');
        if (p.action !== 'start' && !p.note.trim())
            fail('必须填写操作说明');
        if (p.action === 'submit' || p.action === 'close') {
            if (!o.evidence.length)
                fail('必须提供整改附件');
            o.evidence.forEach(verified);
        }
        const from = o.status;
        o.status = p.action === 'start' || p.action === 'return' ? 'in_progress' : p.action === 'submit' ? 'pending_review' : 'closed';
        o.revision++;
        o.updatedAt = Date.now();
        persist(o);
        event(o, p.actor, p.action, p.note, from);
        return getRemediation(cid, o.id);
    });
}
function editable(o: C.RemediationOrder, r: number) {
    revision(o, r);
    if (o.status !== 'open' && o.status !== 'in_progress')
        fail('待复查或关闭后不能修改附件');
}
export function addRemediationEvidence(cid: string, raw: C.AddRemediationEvidenceInput) {
    const p = parse(C.addRemediationEvidenceInputSchema, raw);
    let written = '';
    try {
        return tx(() => {
            const o = getRemediation(cid, p.orderId);
            editable(o, p.expectedRevision);
            const id = crypto.randomUUID();
            const b = Buffer.from(p.bytes);
            const e: C.RemediationEvidence = {
                id,
                orderId: o.id,
                fileName: p.fileName,
                sha256: crypto.createHash('sha256').update(b).digest('hex'),
                byteSize: b.length,
                note: p.note || '',
                createdAt: Date.now()
            };
            written = asset(id);
            fs.writeFileSync(written, b, {
                flag: 'wx'
            });
            getDB().prepare('INSERT INTO remediation_evidence(id,order_id,payload) VALUES(?,?,?)').run(id, o.id, JSON.stringify(e));
            o.revision++;
            o.updatedAt = Date.now();
            persist(o);
            event(o, '本机操作', 'add_evidence', e.fileName, o.status);
            return getRemediation(cid, o.id);
        });
    }
    catch (e) {
        if (written && fs.existsSync(written))
            fs.unlinkSync(written);
        throw e;
    }
}
export function removeRemediationEvidence(cid: string, raw: C.RemoveRemediationEvidenceInput) {
    const p = parse(C.removeRemediationEvidenceInputSchema, raw);
    return tx(() => {
        const r: any = getDB().prepare('SELECT * FROM remediation_evidence WHERE id=? AND removed_at IS NULL').get(p.id);
        if (!r)
            fail('附件不存在');
        const o = getRemediation(cid, r.order_id);
        editable(o, p.expectedRevision);
        getDB().prepare('UPDATE remediation_evidence SET removed_at=? WHERE id=?').run(Date.now(), p.id);
        o.revision++;
        o.updatedAt = Date.now();
        persist(o);
        event(o, '本机操作', 'remove_evidence', JSON.parse(r.payload).fileName, o.status);
        return getRemediation(cid, o.id);
    });
}
export function readRemediationEvidence(cid: string, id: string): C.RemediationEvidenceRead {
    const r: any = getDB().prepare('SELECT * FROM remediation_evidence WHERE id=? AND removed_at IS NULL').get(id);
    if (!r)
        fail('附件不存在');
    getRemediation(cid, r.order_id);
    const e: C.RemediationEvidence = JSON.parse(r.payload);
    return {
        fileName: e.fileName,
        bytes: new Uint8Array(verified(e)),
        sha256: e.sha256
    };
}
