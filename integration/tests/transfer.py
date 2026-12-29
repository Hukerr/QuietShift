"""Run the transfer tests with an ephemeral TLS root trusted only by child Node."""
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from customer import certificate


if __name__ == '__main__':
    with TemporaryDirectory(prefix='qs-tls-') as folder:
        root = Path(folder)
        certificate(root)
        env = dict(os.environ, NODE_EXTRA_CA_CERTS=str(root / 'loopback.pem'),
                   NODE_TLS_REJECT_UNAUTHORIZED='1', NO_PROXY='127.0.0.1', no_proxy='127.0.0.1')
        subprocess.run(['node', '--test', 'transfer.test.cjs'], cwd=Path(__file__).parent,
                       check=True, env=env, timeout=120)
