# C1 恢复点

## 2026-11-09 继续

- 三个实施块已交回，保留现有源文件与初始 baseline，不重做已完成代码。详细范围见 c1-convergence-plan.md 和三个 c1-*-validation.md。
- root 实际读取 `artifacts/c1-convergence-20261108/full-tests.log`：39 files / 188 tests，EXIT_CODE=0；typecheck.log、contracts.log、build.log 均 EXIT_CODE=0。本次不机械重跑。
- root 读取旧两个 subagent 原始 session：c1_acceptance (01a1bb18-2f2b-7bc1-ae94-6cb20f800a3b) 运行45秒、c1_review (01a1bb18-d95f-70f3-b084-c13af908110f) 运行13秒后均 usage_limit_exceeded，last_agent_message=null；没有把中断当完成。新 C1 E2E脚本/最终报告未落盘，没有真实闭环通过证据。
- 当前重新委派 c1_acceptance_resume（gpt-6.1-sol/medium）接续剩余 A+B回归、C1真实UI/重启/ZIP恢复及更新Windows包；c1_review_resume（gpt-6.1-sol/max/read-only）仅恢复本轮未完成的唯一审查。两者 fork none，不触真实企业DB，不安装发布或升级依赖。
- 源码恢复哈希：artifacts/c1-convergence-20261108/recovery-code-20261109.json。实际通过结果和新发现继续追加；当前总体尚未完成。

## 已完成的真实验收与唯一审查结论

- c1_acceptance_resume 实际 A+B 41 checkpoints 通过：ab-regression-resumed.log，AB证据2026-11-09T09-25-35-230Z。
- 新 C1 `npm run test:e2e:c1` 10组通过，c1-e2e-final.log、e2e-1794216862132/result.json。root直接读取结果和03-closed-history截图。覆盖真实UI两来源、附件/退回/关闭、三次启动、全库关联、许可拒绝、真实ZIP恢复后六表逐行/附件SHA与B指纹；临时目录和三个本次PID退出。QA已交回、尚未打包。
- c1_review_resume FINAL（只读，未测试/改文件）：三项实质问题。P1 ArticleTable虚拟transform行内fixed表单定位/卸载丢失；P2 RightPanel异步关联点击仅company检查，旧点击晚到覆盖新导航；P2 search首次初始化在外层事务savepoint后缓存成功，外层回滚撤销触发器后快路径误判，英文可能漏检。
- 交c1_review_fixes（gpt-6.1-sol/medium、fork none）修上述三处及针对性测试，仅补工作区标题/操作历史中文/关闭后只读的语义。禁止扩大功能或改后端契约。不启动第二reviewer。
- 当前188/AB41/C1十组均为窄修之前结果，不能当修后已验收。待修复整块交回，root接受定向证据后再followup原QA c1_acceptance_resume：统一type/build、最新真实UI边界+C1/必要AB、更新unpacked/NSIS，仅构建不安装发布。当前总体未完成。

## 审查窄修已交回，等待最后冻结版本验收

- c1_review_fixes 已FINAL：3 files / 14 tests exit0、最终typecheck exit0。FTS新增真实回归在修前确实exit1（英文命中漏id=0），修后通过。
- root已查看修后关键源码：ArticleTable唯一稳定挂载+body portal；RightPanel点击序号/文件tab条款订阅/同company导航上下文检查；FTS快路径核对sqlite_master中四个trigger。另有工作区正确标题、中文历史和关闭后只读，以及旧表单卸载后提交回包不关闭新表单。详见c1-review-fixes-validation.md。
- root已明确最后生产freeze，并followup原QA c1_acceptance_resume（不是新agent重复执行）。QA正在增补真正普通折叠虚拟行、viewport几何、源行滚出卸载后字段保留以及清理来源验证；新版最终fullsuite/types/build、AB/C1、packaged smoke和Windowsunpacked/NSIS随后进行。新增生产改动后做一次全套是必要回归，原188记录保留，不在无变化时循环测试。
- 不再启动reviewer；无新的真实失败不扩大范围。当前总体仍未完成，不把旧安装包说成最新C1包。

## 2026-11-09 正式完成

- 最后冻结版本full suite为41files/198tests，frozen-full-tests.log EXIT_CODE=0；frozen-typecheck/contracts/build均0，旧188归档保留。
- 最后AB41与C1十三组均0。C1最终e2e-1794217856444/result.json已由root直接读取，包含虚拟行真实卸载+字段保留+body/viewport、导航与公司session清理旧来源、完整双来源闭环和六表/附件SHA恢复。root查看了00-boundary-virtual-unmount截图，表单实际完整可见。
- frozen-unpacked.log/frozen-nsis.log均0。实际packaged-2026-11-09T09-53-42-923Z/packaged-smoke-results.json由root读取，passed7/0、rendererErrors=[]、真实loopback在线到断网阻断且计数不增长、本地file资源重载、包内SQLite SELECT1/ONNX exports10，模型仍明确不可用。最新安装包418321315bytes，SHA清单frozen-package-sha256.json。
- 原验收agent最后FINAL：本次temp、专属PID及loopback均清理，无生产代码新改动、无真实企业DB修改、无安装发布/依赖升级/commit/stage。root已接受本轮唯一审查后的三处修复，没有再启动reviewer或重复无变化检查。
- 最终记录docs/c1-final-validation.md已将最新结果置顶、旧188/十组明确标为归档。当前请求范围全部完成。后续从新的明确需求继续，不将后续OCR、embedding、版本管理、培训或C2许可完整执行链误认为本轮范围。
