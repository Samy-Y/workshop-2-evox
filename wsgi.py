"""
WSGI entry point for PythonAnywhere (and any standard WSGI server such as Gunicorn/uWSGI).

On PythonAnywhere, in your WSGI configuration file (/var/www/<username>_pythonanywhere_com_wsgi.py),
point sys.path to this repository folder and import `application` from `wsgi`:

    import os
    import sys

    project_home = '/home/<username>/workshop-2-evox'
    if project_home not in sys.path:
        sys.path.insert(0, project_home)

    os.environ['PRESENTER_PIN'] = '2026'  # À personnaliser avant le jour J
    from wsgi import application
"""

import os
import sys

PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
if PROJECT_DIR not in sys.path:
    sys.path.insert(0, PROJECT_DIR)

os.environ.setdefault("PRESENTER_PIN", "2026")

from app import app as application  # noqa: E402
