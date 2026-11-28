"""Pinned identities for the one-time removal of historical installer blobs."""

# Original signed source and rewritten tag commit, keyed by Windows version.
WINDOWS_TAGS = {
    (2, 0, 0): ("621abacf02fc0c3acb6ed41cda3ae3e5cd874868", "3a8113434ce7df4fded1b7183d7eb298927fd71f"),
    (2, 1, 0): ("4ccfd4fbc70898e1ec4a4df38238e17490395d30", "8490ec1f394540d2292d30041e43890d74746da1"),
    (2, 2, 0): ("308a7d0cdbc7bfecaedbf239b03ab0e305a50938", "ea3584128627ab8e71d05271e70caaed3c1f0f7d"),
    (2, 2, 1): ("86d7588d1bf882dd85c48cb5ac148ca3a7068ebf", "d76c20abbc19686c06824566ab2a5df54ed2e5d9"),
    (2, 3, 0): ("647f76ccbc6f3be72494daad63e6b50918c57369", "b1b4860fbb64515dd57ea22877956d0474aa9ade"),
    (2, 3, 1): ("14302223f6814f28694038057e57a4febcdc3f83", "e1f03ab26cfa0bd288aba3908298b63f6c37ff5c"),
    (2, 3, 2): ("039d2892d7e23de93e8c445da8cde3820e1be9b6", "e2743cb79012ecdc6c1284460bed650e390f5064"),
}

# Merged PRs after the latest extension release at the time of the rewrite.
# GitHub retains the original merge identity in PR metadata.
MERGED_PRS = {
    "e2743cb79012ecdc6c1284460bed650e390f5064": (63, "039d2892d7e23de93e8c445da8cde3820e1be9b6"),
    "cf08ea7672d60b17cf3fb0ef20e92a246ad12569": (64, "3a72a2bf46cbf06d8f0d494527e43078d799fffa"),
    "f704ba242094de59cb3c236732090bcc16086cbf": (65, "f1514b03fb8aedab2d77af35d0beec458f4f9e0f"),
    "d6dd1a64d1506df68813af18b46256c81ea04324": (67, "d05c059f9c2af8c969a18c72aa53678b9a356b6a"),
}


def source_matches_tag(numeric, signed_source, tag_commit):
    return signed_source == tag_commit or WINDOWS_TAGS.get(numeric) == (signed_source, tag_commit)
