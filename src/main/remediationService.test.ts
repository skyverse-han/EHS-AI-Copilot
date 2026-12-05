import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
vi.mock('electron', () => ({
    BrowserWindow: {
        getAllWindows: () => []
    }
}));
import { closeDB, getDB } from '../db/database';
import { CURRENT_SCHEMA_VERSION, initDatabase, seedCompanyProfile } from '../db/init';
import * as S from './remediationService';
let root: string;
const profile = {
    id: 'c1',
    name: '企业',
    industry: '制造',
    scale: '小型',
    processDesc: '生产',
    specialEquipment: [],
    chemicals: [],
    riskTags: []
};
const input = {
    requestId: 'r1',
    sourceKind: 'article' as const,
    sourceId: 'a',
    title: '整改',
    description: '问题',
    responsiblePerson: '负责人',
    deadline: '2026-12-31',
    plan: '维修',
    actor: '操作人'
};
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-remediation-'));
    initDatabase(root);
    seedCompanyProfile(profile);
    getDB().prepare("INSERT INTO regulation_files(id,file_name,file_type,upload_time,regulation_name) VALUES('f','测试.pdf','pdf',1,'测试法规')").run();
    getDB().prepare("INSERT INTO articles(id,regulation_file_id,article_number,content,is_compliant,assessment_status) VALUES('a','f','第一条','原文',0,'non_compliant')").run();
});
afterEach(() => {
    closeDB();
    fs.removeSync(root);
});
it('工单摘要包含更新较早的未关闭工单，详情单独读取', () => {
    const order = S.createRemediation('c1', input);
    const { events, evidence, ...payload } = order;
    const db = getDB();
    const insert = db.prepare('INSERT INTO remediation_orders VALUES(?,?,?,?,?,?,?,?)');
    db.transaction(() => {
        for (let index = 0; index < 1000; index += 1) {
            const id = `closed-${index}`;
            insert.run(id, 'c1', order.sourceKind, order.sourceId, 'closed', 2,
                JSON.stringify({ ...payload, id, status: 'closed', revision: 2 }), order.updatedAt + index + 1);
        }
    })();

    const summaries = S.listRemediationOrderSummaries('c1');
    expect(summaries).toHaveLength(1001);
    expect(summaries.at(-1)).toEqual({
        id: order.id, title: order.title, deadline: order.deadline, responsiblePerson: order.responsiblePerson,
        status: 'open', revision: 1,
    });
    expect(S.getRemediation('c1', order.id).events).toHaveLength(1);
});
it('新库和画像重启不被seed覆盖', () => {
    S.saveRiskCompanyProfile('c1', profile);
    closeDB();
    initDatabase(root);
    seedCompanyProfile({
        ...profile,
        name: '新名称'
    });
    expect(S.getRiskCompanyProfile('c1')).toMatchObject({
        processDesc: '生产',
        name: '新名称'
    });
    expect(getDB().prepare("SELECT value FROM settings WHERE key='schema_version'").get())
        .toEqual({ value: String(CURRENT_SCHEMA_VERSION) });
});
it('幂等、同源去重、来源和公司隔离', () => {
    const o = S.createRemediation('c1', input);
    expect(S.createRemediation('c1', input).id).toBe(o.id);
    expect(S.createRemediation('c1', {
        ...input,
        requestId: 'r2'
    }).id).toBe(o.id);
    expect(() => S.createRemediation('c1', {
        ...input,
        title: 'changed'
    })).toThrow();
    expect(() => S.createRemediation('c1', {
        ...input,
        requestId: 'x',
        sourceId: 'missing'
    })).toThrow();
    seedCompanyProfile({
        ...profile,
        id: 'c2'
    });
    expect(() => S.getRemediation('c2', o.id)).toThrow();
    getDB().prepare("UPDATE articles SET is_compliant=1").run();
    expect(() => S.createRemediation('c1', {
        ...input,
        requestId: 'r3'
    })).toThrow();
});
it('提交退回复查关闭与事件事务及revision', () => {
    let o = S.createRemediation('c1', input);
    const act = (action: 'start' | 'submit' | 'return' | 'close', note = '说明') => S.transitionRemediation('c1', {
        id: o.id,
        expectedRevision: o.revision,
        action,
        actor: '检查员',
        note
    });
    expect(() => act('close')).toThrow();
    o = act('start');
    expect(() => S.transitionRemediation('c1', {
        id: o.id,
        expectedRevision: 1,
        action: 'submit',
        actor: '检查员',
        note: '完成'
    })).toThrow();
    expect(() => act('submit')).toThrow();
    o = S.addRemediationEvidence('c1', {
        orderId: o.id,
        expectedRevision: o.revision,
        fileName: '证据.txt',
        bytes: new Uint8Array([
            1, 2
        ])
    });
    expect(() => act('submit', '')).toThrow();
    o = act('submit');
    expect(() => S.removeRemediationEvidence('c1', {
        id: o.evidence[0].id,
        expectedRevision: o.revision
    })).toThrow();
    o = act('return');
    o = act('submit');
    o = act('close');
    expect(o.status).toBe('closed');
    expect(o.events.map(e => e.action)).toEqual([
        'create', 'start', 'add_evidence', 'submit', 'return', 'submit', 'close'
    ]);
    expect(getDB().prepare("SELECT is_compliant, assessment_status FROM articles WHERE id='a'").get()).toEqual({
        is_compliant: 0,
        assessment_status: 'non_compliant',
    });
});
it('附件篡改或缺失拒绝且状态不变', () => {
    let o = S.createRemediation('c1', input);
    o = S.transitionRemediation('c1', {
        id: o.id,
        expectedRevision: 1,
        action: 'start',
        actor: '负责人',
        note: ''
    });
    o = S.addRemediationEvidence('c1', {
        orderId: o.id,
        expectedRevision: o.revision,
        fileName: 'a.txt',
        bytes: new Uint8Array([
            1
        ])
    });
    const file = path.join(root, 'evidence', 'remediation', o.evidence[0].id);
    fs.writeFileSync(file, 'x');
    expect(() => S.readRemediationEvidence('c1', o.evidence[0].id)).toThrow();
    fs.removeSync(file);
    expect(() => S.transitionRemediation('c1', {
        id: o.id,
        expectedRevision: o.revision,
        action: 'submit',
        actor: '负责人',
        note: '完成'
    })).toThrow();
    expect(S.getRemediation('c1', o.id).status).toBe('in_progress');
});
it('7到8迁移保留备份且失败整体回滚', () => {
    getDB().exec("DROP TABLE remediation_requests;DROP TABLE remediation_events;DROP TABLE remediation_evidence;DROP TABLE remediation_orders;DROP TABLE inspection_executions;DROP TABLE risk_company_profiles;UPDATE settings SET value='7' WHERE key='schema_version';CREATE TABLE remediation_orders(bad TEXT);");
    closeDB();
    expect(() => initDatabase(root)).toThrow(/回滚/);
    expect((getDB().prepare("SELECT value FROM settings WHERE key='schema_version'").get() as any).value).toBe('7');
    expect(getDB().prepare("SELECT name FROM sqlite_master WHERE name='risk_company_profiles'").get()).toBeUndefined();
    getDB().exec('DROP TABLE remediation_orders');
    closeDB();
    initDatabase(root);
    expect(S.createRemediation('c1', input).id).toBeTruthy();
    expect(fs.readdirSync(root).some(n => n.includes('backup') || n.includes('migration'))).toBeTruthy();
});
it('检查issue与passed边界、风险归属和执行快照', () => {
    const db = getDB();
    db.exec("INSERT INTO dp_activities(id,company_id,name,activity_type) VALUES(1,'c1','生产','regular');INSERT INTO dp_risk_items(id,activity_id,company_id,hazard_source,hazard_category,accident_type,risk_level) VALUES(1,1,'c1','火源','energy','火灾','red');INSERT INTO dp_inspection_items(id,risk_item_id,company_id,frequency,control_level,content,standard) VALUES(1,1,'c1','daily','post','检查消防','完好');");
    expect(() => S.recordInspection('c1', {
        inspectionItemId: 1,
        result: 'issue',
        inspector: '检查员',
        note: ''
    })).toThrow();
    expect(() => S.recordInspection('c1', {
        inspectionItemId: 999,
        result: 'passed',
        inspector: '检查员',
        note: ''
    })).toThrow();
    const pass = S.recordInspection('c1', {
        inspectionItemId: 1,
        result: 'passed',
        inspector: '检查员',
        note: ''
    });
    expect(() => S.createRemediation('c1', {
        ...input,
        sourceKind: 'inspection',
        sourceId: pass.id
    })).toThrow();
    const issue = S.recordInspection('c1', {
        inspectionItemId: 1,
        result: 'issue',
        inspector: '检查员',
        note: '损坏'
    });
    const order = S.createRemediation('c1', {
        ...input,
        sourceKind: 'inspection',
        sourceId: issue.id
    });
    expect(order.sourceSnapshot.content).toContain('损坏');
    db.prepare("UPDATE dp_inspection_items SET content='新模板'").run();
    expect(S.listInspectionExecutions('c1').find(e => e.id === issue.id)?.sourceSnapshot.title).toBe('检查消防');
    db.prepare("INSERT INTO companies(id,name,created_at,updated_at) VALUES('c2','其他企业',1,1)").run();
    expect(() => S.recordInspection('c2', {
        inspectionItemId: 1,
        result: 'passed',
        inspector: '检查员',
        note: ''
    })).toThrow();
    db.exec("UPDATE dp_risk_items SET company_id='c2'");
    expect(() => S.recordInspection('c1', {
        inspectionItemId: 1,
        result: 'passed',
        inspector: '检查员',
        note: ''
    })).toThrow();
});
it('事件写入失败时回滚状态，移除附件保留审计且旧版本拒绝', () => {
    let o = S.createRemediation('c1', input);
    o = S.addRemediationEvidence('c1', {
        orderId: o.id,
        expectedRevision: o.revision,
        fileName: '证据.txt',
        bytes: new Uint8Array([9])
    });
    const e = o.evidence[0];
    expect(() => S.removeRemediationEvidence('c1', {
        id: e.id,
        expectedRevision: 1
    })).toThrow();
    o = S.removeRemediationEvidence('c1', {
        id: e.id,
        expectedRevision: o.revision
    });
    expect(o.evidence).toHaveLength(0);
    expect(() => S.readRemediationEvidence('c1', e.id)).toThrow();
    expect((getDB().prepare('SELECT removed_at FROM remediation_evidence WHERE id=?').get(e.id) as any).removed_at).toBeGreaterThan(0);
    getDB().exec("CREATE TRIGGER reject_event BEFORE INSERT ON remediation_events BEGIN SELECT RAISE(ABORT,'forced event failure'); END");
    expect(() => S.transitionRemediation('c1', {
        id: o.id,
        expectedRevision: o.revision,
        action: 'start',
        actor: '操作员',
        note: ''
    })).toThrow();
    const after = S.getRemediation('c1', o.id);
    expect(after.status).toBe('open');
    expect(after.revision).toBe(o.revision);
    expect(after.events).toHaveLength(o.events.length);
});
