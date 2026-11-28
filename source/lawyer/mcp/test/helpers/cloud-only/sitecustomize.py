# Test only: report the files named in COCLERK_TEST_CLOUD_ONLY as cloud-only placeholders of Microsoft's file sync.
import os
_names = set(filter(None, os.environ.get("COCLERK_TEST_CLOUD_ONLY", "").split("|")))
if _names:
    _real_stat = os.stat

    class _Placeholder:
        def __init__(self, st):
            self._st = st
            self.st_file_attributes = getattr(st, "st_file_attributes", 0) | 0x400000 | 0x1000

        def __getattr__(self, name):
            return getattr(self._st, name)

        def __getitem__(self, i):
            return self._st[i]

    def _stat(path, *args, **kwargs):
        st = _real_stat(path, *args, **kwargs)
        try:
            name = os.path.basename(os.fsdecode(path))
        except TypeError:
            return st
        return _Placeholder(st) if name in _names else st

    os.stat = _stat
