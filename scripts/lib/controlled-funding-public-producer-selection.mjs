/** Public provenance only. Activation needs exact independent artifact and lead review. */
export const initialPublicProducerAdmission = Object.freeze({
  schema: 1,
  caseId: 'initial-alice-pair-public-producers-v1',
  policySha256: 'c493e40706e04bb1787b50a618878b09f9555136b96310fd37a58c1c9d2a9d14',
  independentArtifactReviewSha256: 'd843ee90d02bfcb3f79f6c9f3e4be393cf94f15cf79904c1b7ffb793f5f2f5f2',
  leadReviewSha256: '9884b1e95ff27ac34e283a926e7c7feb7056f14080167d595e746ac66bd09808',
  artifacts: Object.freeze({
    'inline-addon': Object.freeze({producerCommit: '9d627b393c8f0375c0b2b607dcfd8b488fbb7ab9', manifestSha256: '133005fe0782c4e90060bcee34aa425edad0c06be4e4295bfdc5ff19925dc2ff'}),
    'memory-producer': Object.freeze({producerCommit: '9782049f5db9ea431cba0ecce6596d46422c6111', manifestSha256: '516ef70d8129e7a417cc2d20b7fe73e2e596d280eed12fa98a1c6292fd513751'}),
  }),
});
