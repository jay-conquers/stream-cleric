"""Checkpoint loader used by the vendored inference code.

The body is Stream Cleric's. The vendored call site stays this import so a
later spike can point the same name at another loader.
"""


def load_checkpoint(path):
    from rvc_safe_load import load_weights

    return load_weights(path)
