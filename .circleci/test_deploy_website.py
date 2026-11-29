import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from deploy_website import deploy, publish_tree, REF


class WebsiteDeploymentTests(unittest.TestCase):
    def test_disabled_and_private_repositories_never_write(self):
        with patch.dict(os.environ, {"AZAR_WEBSITE_DEPLOY_ENABLED": "false"}), \
             patch("deploy_website.exact_main") as main:
            with self.assertRaisesRegex(ValueError, "disabled"):
                deploy()
            main.assert_not_called()
        with patch.dict(os.environ, {"AZAR_WEBSITE_DEPLOY_ENABLED": "true", "GH_PAGES_TOKEN": "test"}), \
             patch("deploy_website.exact_main", return_value="a" * 40), \
             patch("deploy_website.github", return_value={"full_name": "JimMarley420/azar-tools", "private": True, "visibility": "private"}), \
             patch("deploy_website.render_published") as render, patch("deploy_website.publish_tree") as publish:
            with self.assertRaisesRegex(ValueError, "public repository"):
                deploy()
            render.assert_not_called()
            publish.assert_not_called()

    def test_fast_forward_generated_tree_and_idempotency(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            remote = root / "remote.git"
            subprocess.run(["git", "init", "--bare", str(remote)], check=True, capture_output=True)
            def run(*args):
                return subprocess.check_output(["git", "--git-dir", str(remote), *args], text=True).strip()
            def publish(name, files, verify=lambda: None):
                output = root / name
                output.mkdir()
                for relative, text in files.items():
                    target = output / relative
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(text)
                publish_tree(output, str(remote), os.environ.copy(), "a" * 40, verify)
            publish("first", {"index.html": "old", "obsolete.html": "remove"})
            first = run("rev-parse", REF)
            publish("second", {"index.html": "new", "fr/index.html": "bonjour"})
            second = run("rev-parse", REF)
            self.assertNotEqual(first, second)
            self.assertEqual(run("rev-parse", REF + "^"), first)
            self.assertEqual(run("ls-tree", "-r", "--name-only", REF).splitlines(), ["fr/index.html", "index.html"])
            publish("unchanged", {"index.html": "new", "fr/index.html": "bonjour"})
            self.assertEqual(run("rev-parse", REF), second)
            def stale():
                raise ValueError("stale source")
            with self.assertRaisesRegex(ValueError, "stale source"):
                publish("stale", {"index.html": "stale"}, stale)
            self.assertEqual(run("rev-parse", REF), second)


if __name__ == "__main__":
    unittest.main()
