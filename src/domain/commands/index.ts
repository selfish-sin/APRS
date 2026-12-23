/**
 * 命令清单。页面调 `dispatch(名字, 输入)`；名字会记进日志，所以名字是稳定的接口——
 * 要改名得带迁移。每个命令都有测试（src/domain/__tests__/）。
 */
import type { Command } from "./core";
import { createGuild, setRules } from "./guild";
import { createAccount, deactivateMember, joinMember, setAccountLang, setPasscode, setRole, updateMember } from "./member";
import { createProject, hubDispatch, setRate, setReviewer, updateProject } from "./project";
import { assignTask, claimTask, enroll, expireTask, reclaimTask, releaseTask, reopenTask, reviewTask, submitTask, unenroll } from "./task";
import { makeRuling, openThread, replyThread, resolveThread } from "./thread";
import { addFile, annotateFile, archiveFile, moveFile, renameFile, tagFile } from "./file";
import { checkWork, logWork, unlogWork } from "./work";
import { addPin, reopenPin, replyPin, resolvePin } from "./pin";
import { markLinkBroken, replaceLink } from "./links";
import { addPosition, draftProject, removePosition, setPipeline, setStaff, setStructure, startProject } from "./zero";
import { acceptStage, addCuts, addStage, archiveCut, disableStage, extendProject, extendStage, extendTask, moveStage, removeStage, updateCut, updateStage } from "./edit";
import { assignRole, publishTask, setStageLock, setStagePeriod, setStageRate, unassignRole } from "./flex";
import { addBlock, archivePage, createPage, moveBlock, removeBlock, renamePage, updateBlock } from "./page";
import { assignStagePerson, setSetupStep, unassignStagePerson } from "./route";
import { addSpecial, removeSpecial, updateSpecial } from "./special";
import { addAuditItems, decideAuditCell, handInAudit, regroupAudit, reviewAudit, setAuditStep, startAudit, undoAudit, writeAudit } from "./audit";
import { confirmDelivery, receiveUpstream, setPayable, setStagePrice, vetoDelivery, withdrawDelivery } from "./handoff";
import { closeCheckPeriod, importCheck, ruleCheck, setCheckPeriod } from "./check";

export const COMMANDS = {
  "guild.create": createGuild,
  "rules.set": setRules,
  "member.join": joinMember,
  "member.set_role": setRole,
  "member.update": updateMember,
  "member.deactivate": deactivateMember,
  "account.create": createAccount,
  "account.set_passcode": setPasscode,
  "account.set_lang": setAccountLang,
  "enroll.add": enroll,
  "enroll.remove": unenroll,
  "task.claim": claimTask,
  "task.submit": submitTask,
  "task.release": releaseTask,
  "task.expire": expireTask,
  "task.reclaim": reclaimTask,
  "task.reopen": reopenTask,
  "task.assign": assignTask,
  "task.review": reviewTask,
  "task.publish": publishTask,
  "link.mark_broken": markLinkBroken,
  "project.draft": draftProject,
  "project.set_structure": setStructure,
  "project.set_pipeline": setPipeline,
  "project.start": startProject,
  "project.extend": extendProject,
  "staff.set": setStaff,
  "staff.add_position": addPosition,
  "staff.remove_position": removePosition,
  "stage.add": addStage,
  "stage.update": updateStage,
  "stage.move": moveStage,
  "stage.remove": removeStage,
  "stage.disable": disableStage,
  "stage.accept": acceptStage,
  "stage.extend": extendStage,
  "task.extend": extendTask,
  "cut.add": addCuts,
  "cut.update": updateCut,
  "cut.archive": archiveCut,
  "link.replace": replaceLink,
  "role.assign": assignRole,
  "role.unassign": unassignRole,
  "stage.set_lock": setStageLock,
  "stage.set_period": setStagePeriod,
  "stage.set_rate": setStageRate,
  "project.create": createProject,
  "project.update": updateProject,
  "stage.set_reviewer": setReviewer,
  "stage.assign": assignStagePerson,
  "stage.unassign": unassignStagePerson,
  "project.set_setup_step": setSetupStep,
  "template.set_rate": setRate,
  "hub.dispatch": hubDispatch,
  "thread.open": openThread,
  "thread.reply": replyThread,
  "thread.resolve": resolveThread,
  "ruling.make": makeRuling,
  "file.add": addFile,
  "file.rename": renameFile,
  "file.tag": tagFile,
  "file.move": moveFile,
  "file.archive": archiveFile,
  "file.annotate": annotateFile,
  "task.log_work": logWork,
  "task.unlog_work": unlogWork,
  "task.check_work": checkWork,
  "pin.add": addPin,
  "pin.reply": replyPin,
  "pin.resolve": resolvePin,
  "pin.reopen": reopenPin,
  "page.create": createPage,
  "page.rename": renamePage,
  "page.archive": archivePage,
  "block.add": addBlock,
  "block.update": updateBlock,
  "block.move": moveBlock,
  "block.remove": removeBlock,
  "special.add": addSpecial,
  "special.update": updateSpecial,
  "special.remove": removeSpecial,
  "audit.start": startAudit,
  "audit.add": addAuditItems,
  "audit.step": setAuditStep,
  "audit.review": reviewAudit,
  "audit.decide": decideAuditCell,
  "audit.regroup": regroupAudit,
  "audit.hand_in": handInAudit,
  "audit.write": writeAudit,
  "audit.undo": undoAudit,
  "check.setPeriod": setCheckPeriod,
  "check.closePeriod": closeCheckPeriod,
  "check.import": importCheck,
  "check.rule": ruleCheck,
  "stage.set_price": setStagePrice,
  "task.confirm": confirmDelivery,
  "task.veto": vetoDelivery,
  "task.withdraw": withdrawDelivery,
  "task.receive": receiveUpstream,
  "payable.set": setPayable,
} as const;

export type CommandName = keyof typeof COMMANDS;
export type CommandInput<N extends CommandName> = (typeof COMMANDS)[N] extends Command<infer I> ? I : never;

export type { Command, Ctx, DomainError, Result } from "./core";
export { isAdmin, isReviewer } from "./core";
