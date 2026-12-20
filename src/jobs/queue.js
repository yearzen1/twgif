// 下载任务队列：并发上限、排队、任务卡状态与调度
import { toast, createToastCard } from '../ui/toast.js';

export const MAX_JOBS = 2;        // 同时运行的任务数
const MAX_QUEUE = 10;             // 排队上限，防止连点堆内存
const activeJobs = new Set();
const jobQueue = [];
let jobSeq = 0;
let jobRunners = {};

// 由 main.js 在启动时注入 gif / video / image 三种任务执行器，避免 queue 与具体任务模块循环依赖
export function registerJobRunners(map) {
  jobRunners = map || {};
}

function syncQueueCards() {
  for (let i = 0; i < jobQueue.length; i++) {
    jobQueue[i].card.set('排队中 · 前面还有 ' + (i + 1) + ' 个任务', null);
  }
}

function pumpJobs() {
  while (activeJobs.size < MAX_JOBS && jobQueue.length) {
    const job = jobQueue.shift();
    activeJobs.add(job);
    job.card.el.setAttribute('data-state', 'running');
    runJob(job);
  }
  syncQueueCards();
}

function enqueueJob(ctx, type) {
  if (!ctx || !ctx.id) {
    toast('未找到推文信息', 3000);
    return null;
  }
  if (activeJobs.size + jobQueue.length >= MAX_JOBS + MAX_QUEUE) {
    toast('任务队列已满，请稍候', 2500);
    return null;
  }

  const seq = ++jobSeq;
  const job = { seq, ctx, type, card: createToastCard({ job: seq }) };
  job.card.el.setAttribute('data-job-type', type);
  job.card.set('排队中…', null);
  jobQueue.push(job);
  pumpJobs();
  return job;
}

export function enqueueGifJob(ctx) { return enqueueJob(ctx, 'gif'); }
export function enqueueVideoJob(ctx) { return enqueueJob(ctx, 'video'); }
export function enqueueImageJob(ctx) { return enqueueJob(ctx, 'image'); }

// 兼容旧入口（测试与外部调用）
export function runGifJob(ctx) {
  return enqueueGifJob(ctx);
}

export function runVideoJob(ctx) {
  return enqueueVideoJob(ctx);
}

export function runImageJob(ctx) {
  return enqueueImageJob(ctx);
}

export async function runJob(job) {
  try {
    const runner = jobRunners[job.type];
    if (!runner) throw new Error('未知任务类型：' + job.type);
    await runner(job);
  } catch (err) {
    console.error('[twgif]', err);
    const card = job.card;
    card.set((job.type === 'gif' ? '生成失败：' : '保存失败：') + String((err && err.message) || err), null);
    card.el.setAttribute('data-state', 'failed');
    card.hideAfter(5000, true);
  } finally {
    activeJobs.delete(job);
    pumpJobs();
  }
}

export function activeJobCount() {
  return activeJobs.size;
}

export function queuedJobCount() {
  return jobQueue.length;
}
