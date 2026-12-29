"""Run the bundled, pinned generator without loading code from the scanned application."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / 'engine/assist'))
from quietshift_assist.cli import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
