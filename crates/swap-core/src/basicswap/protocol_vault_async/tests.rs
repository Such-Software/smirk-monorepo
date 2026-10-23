use super::fixture;

#[test]
fn async_success_commits_intent_and_readback_in_both_roles_and_directions() {
    fixture::success();
}
#[test]
fn async_unpolled_reservation_drop_has_no_effect_and_cannot_revive_revocation() {
    fixture::unpolled();
}
#[test]
fn async_cancellation_at_each_step_retains_queued_work_until_terminal() {
    fixture::cancellations();
}
#[test]
fn async_revocation_after_final_storage_completion_never_restores_idle() {
    fixture::revoke_final();
}
#[test]
fn async_wrong_ack_operation_namespace_fence_digest_and_readback_refuse() {
    fixture::ack_and_readback();
}
#[test]
fn async_abort_unknown_and_lost_reply_preserve_distinct_outcomes() {
    fixture::uncertain();
}
#[test]
fn async_atomic_fences_revisions_and_orphan_creation_refuse() {
    fixture::atomic_fences();
}
#[test]
fn async_every_continuation_rechecks_session_generation_and_clock() {
    fixture::fresh_context();
}
#[test]
fn async_ciphertext_binding_and_observation_never_reopen_authoring() {
    fixture::ciphertext_binding();
}
#[test]
fn async_canceled_cleanup_still_retains_the_supervised_queued_commit() {
    fixture::cleanup_cancellation();
}
#[test]
fn async_handle_drop_revokes_its_outstanding_operation() {
    fixture::handle_drop();
}
