//! 阶段时间表：把 duration/target/ramp 转成可查询的目标 VU 曲线。
//!
//! 纯函数，不依赖 Tauri/DB；engine 与单测共用。

use super::models::LoadStage;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StagePlan {
    pub index: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    pub from_vus: u32,
    pub target_vus: u32,
    /// 已按 duration 截断：0..=duration_ms。
    pub ramp_ms: u64,
}

pub fn build_schedule(stages: &[LoadStage]) -> Vec<StagePlan> {
    let mut plans = Vec::with_capacity(stages.len());
    let mut start_ms = 0u64;
    let mut from_vus = 0u32;
    for (index, stage) in stages.iter().enumerate() {
        let duration_ms = stage.duration_secs.saturating_mul(1000);
        let ramp_ms = stage.ramp_secs.saturating_mul(1000).min(duration_ms);
        let end_ms = start_ms.saturating_add(duration_ms);
        plans.push(StagePlan {
            index: index as u32,
            start_ms,
            end_ms,
            from_vus,
            target_vus: stage.target_vus,
            ramp_ms,
        });
        start_ms = end_ms;
        from_vus = stage.target_vus;
    }
    plans
}

pub fn total_duration_ms(plans: &[StagePlan]) -> u64 {
    plans.last().map(|plan| plan.end_ms).unwrap_or(0)
}

/// 返回 `(阶段序号, 瞬时目标 VU)`；阶段结束后返回 `(阶段数, 0)`。
pub fn target_at(plans: &[StagePlan], elapsed_ms: u64) -> (u32, u32) {
    for plan in plans {
        if elapsed_ms < plan.end_ms {
            if plan.ramp_ms == 0 {
                return (plan.index, plan.target_vus);
            }
            let offset = elapsed_ms
                .saturating_sub(plan.start_ms)
                .min(plan.ramp_ms) as u128;
            let ramp = plan.ramp_ms as u128;
            let from = plan.from_vus as u128;
            let target = plan.target_vus as u128;
            // 统一对插值结果取 floor；上升/下降同一公式，u128 防止溢出。
            let value = (from * (ramp - offset) + target * offset) / ramp;
            return (plan.index, value as u32);
        }
    }
    (plans.len() as u32, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stage(duration_secs: u64, target_vus: u32, ramp_secs: u64) -> LoadStage {
        LoadStage {
            duration_secs,
            target_vus,
            ramp_secs,
        }
    }

    #[test]
    fn empty_schedule_returns_end_state() {
        assert_eq!(build_schedule(&[]), Vec::new());
        assert_eq!(total_duration_ms(&[]), 0);
        assert_eq!(target_at(&[], 0), (0, 0));
    }

    #[test]
    fn step_stages_switch_at_boundaries() {
        let plans = build_schedule(&[stage(10, 5, 0), stage(10, 10, 0)]);
        assert_eq!(total_duration_ms(&plans), 20_000);
        assert_eq!(target_at(&plans, 0), (0, 5));
        assert_eq!(target_at(&plans, 9_999), (0, 5));
        assert_eq!(target_at(&plans, 10_000), (1, 10));
        assert_eq!(target_at(&plans, 19_999), (1, 10));
        assert_eq!(target_at(&plans, 20_000), (2, 0));
    }

    #[test]
    fn ramp_up_uses_floored_interpolation() {
        let plans = build_schedule(&[stage(60, 10, 60)]);
        assert_eq!(target_at(&plans, 0), (0, 0));
        assert_eq!(target_at(&plans, 5_000), (0, 0));
        assert_eq!(target_at(&plans, 6_000), (0, 1));
        assert_eq!(target_at(&plans, 30_000), (0, 5));
        assert_eq!(target_at(&plans, 59_999), (0, 9));
        assert_eq!(target_at(&plans, 60_000), (1, 0));
    }

    #[test]
    fn ramp_between_stages_is_continuous() {
        let plans = build_schedule(&[stage(10, 5, 0), stage(20, 10, 10)]);
        assert_eq!(target_at(&plans, 10_000), (1, 5));
        assert_eq!(target_at(&plans, 15_000), (1, 7));
        assert_eq!(target_at(&plans, 19_999), (1, 9));
        assert_eq!(target_at(&plans, 20_000), (1, 10));
        assert_eq!(target_at(&plans, 29_999), (1, 10));
    }

    #[test]
    fn ramp_down_uses_same_formula() {
        let plans = build_schedule(&[stage(30, 10, 0), stage(30, 5, 30)]);
        assert_eq!(target_at(&plans, 30_000), (1, 10));
        assert_eq!(target_at(&plans, 35_000), (1, 9));
        assert_eq!(target_at(&plans, 40_000), (1, 8));
        assert_eq!(target_at(&plans, 50_000), (1, 6));
        assert_eq!(target_at(&plans, 59_999), (1, 5));
        assert_eq!(target_at(&plans, 60_000), (2, 0));
    }

    #[test]
    fn equal_targets_hold_flat() {
        let plans = build_schedule(&[stage(10, 5, 0), stage(10, 5, 5)]);
        assert_eq!(target_at(&plans, 10_000), (1, 5));
        assert_eq!(target_at(&plans, 15_000), (1, 5));
        assert_eq!(target_at(&plans, 19_999), (1, 5));
    }

    #[test]
    fn ramp_longer_than_duration_is_clamped() {
        let plans = build_schedule(&[stage(10, 10, 60)]);
        assert_eq!(plans[0].ramp_ms, 10_000);
        assert_eq!(target_at(&plans, 5_000), (0, 5));
        assert_eq!(target_at(&plans, 10_000), (1, 0));
    }

    #[test]
    fn extreme_secs_do_not_panic() {
        let plans = build_schedule(&[stage(u64::MAX, 10, u64::MAX)]);
        let _ = total_duration_ms(&plans);
        let _ = target_at(&plans, 1_000_000);
        let _ = target_at(&plans, u64::MAX - 1);
    }
}
