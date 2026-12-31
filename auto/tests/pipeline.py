"""Exercise a release in a clean shallow clone and the running editor over loopback HTTPS."""
from pathlib import Path
import os
import sys
from tempfile import TemporaryDirectory

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parents[1]/'integration/tests'))
from customer import certificate  # noqa: E402
from isolate import isolated  # noqa: E402


def main(hosts, output, *, dual=False, components=False):
    with TemporaryDirectory(prefix='qs release ') as tmp:
        home = Path(tmp)
        certificate(home)
        os.environ['NODE_EXTRA_CA_CERTS'] = str(home/'loopback.pem')
        script = TESTS/('component-windows.cjs' if components else 'dual.cjs' if dual else 'pipeline.cjs')
        return isolated(['node', str(script), str(home), str(hosts), sys.executable,
                         str(output)], timeout=110)


if __name__ == '__main__':
    sys.exit(main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), dual='--dual' in sys.argv,
                  components='--components' in sys.argv))
