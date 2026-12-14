"""Contract checks and an opt-in real three-store recovery fixture."""

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "document-recovery-drill.py"
spec = importlib.util.spec_from_file_location("drill", SCRIPT)
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)


def plan():
    return {
        "format": "lumiere-document-drill-v1",
        "recoveryId": "fixture",
        "organizationId": 7,
        "companyId": 3,
        "module": "fixture",
        "sequence": 140,
        "commitChecksum": "1" * 64,
        "postgresSha256": "2" * 64,
        "snapshotSha256": "3" * 64,
        "stdbManifestSha256": "4" * 64,
        **{
            name: {
                "documentId": 22 if name == "purged" else 21,
                "versionId": version,
                "object": f"eu/{version:032x}",
                "sha256": hashlib.sha256(name.encode()).hexdigest(),
            }
            for name, version in (("published", 32), ("withdrawn", 31), ("purged", 33))
        },
    }


class ProbeTests(unittest.TestCase):
    def test_scoped_plan(self):
        drill.validate(plan())
        for field, value in (("companyId", True), ("organizationId", "7 OR TRUE"),
                             ("sequence", 0), ("module", "../escape"), ("recoveryId", "/escape"),
                             ("published", plan()["withdrawn"]),
                             ("purged", plan()["purged"] | {"object": "../" + "0" * 32})):
            with self.subTest(field=field), self.assertRaises(drill.DrillError):
                drill.validate(plan() | {field: value})

    def test_stdb_purge_evidence_and_cursor(self):
        sample = plan()["purged"]
        intent = dict(sample, companyId=3, organizationId=7, legalHold=False,
                      purgeAfterMicros=1, purgedAtMicros=2, url="/api/documents/blobs/object/7/" + sample["object"])
        del intent["object"]
        changes = json.dumps([{"field": "purge_intent", "before": json.dumps(intent), "after": None}])
        live = [[["/api/documents/blobs/object/7/" + plan()[name]["object"]]]
                for name in ("published", "withdrawn")]
        rows = [[[141]], [["1" * 64]], *live, [], [], [["run_document_retention_purge", changes]]]
        drill.check_stdb(plan(), lambda _, it=iter(rows): next(it))
        for index, value in ((0, [[142]]), (1, [["f" * 64]]), (2, []), (3, live[0]),
                             (4, [[22]]), (5, [[33]]), (6, []),
                             (6, [["purge_expired_documents", changes.replace("eu/", "us/")]])):
            answers = rows.copy()
            answers[index] = value
            with self.subTest(index=index), self.assertRaises(drill.DrillError):
                drill.check_stdb(plan(), lambda _, it=iter(answers): next(it))

    def test_postgres_rejects_restored_grant_and_lag(self):
        rows = [["140|" + "1" * 64], [plan()["published"]["sha256"] + "|f"],
                [plan()["withdrawn"]["sha256"] + "|t"]]
        drill.check_postgres(plan(), lambda _, it=iter(rows): next(it))
        for index, value in ((0, ["139|" + "1" * 64]), (1, []),
                             (2, [plan()["withdrawn"]["sha256"] + "|f"])):
            answers = rows.copy()
            answers[index] = value
            with self.subTest(index=index), self.assertRaises(drill.DrillError):
                drill.check_postgres(plan(), lambda _, it=iter(answers): next(it))

    def test_access_both_actors_need_a_positive_read_and_denials_must_be_explicit(self):
        ok = (200, b"published")
        deny = (404, b"")
        replies = [ok, ok, deny, (200, b"withdrawn"), deny, deny, deny, deny]
        with patch.object(drill, "http", side_effect=replies) as http:
            drill.check_access(plan(), "author", "reader")
            self.assertEqual(len(replies), http.call_count)
            self.assertEqual(http.call_args_list[0].args[2], "reader")
            self.assertIn("versionId=31", http.call_args_list[5].args[1])
            self.assertIn("blobs/object/7/", http.call_args_list[6].args[1])
        for index in range(len(replies)):
            for bad in ((401, b""), (500, b""), (302, b""), (200, b"wrong bytes")):
                answers = replies.copy()
                answers[index] = bad
                with self.subTest(index=index, status=bad[0]), patch.object(drill, "http", side_effect=answers):
                    with self.assertRaises(drill.DrillError):
                        drill.check_access(plan(), "author", "reader")

    def test_execution_refuses_external_network(self):
        with tempfile.TemporaryDirectory() as root:
            with patch.object(sys, "argv", [str(SCRIPT), root, "pin", "--execute", "--keys", root,
                                             "--scratch", root, "--engine-image", "image"]), \
                 patch.object(drill, "read_pinned", return_value=plan()), \
                 patch.object(drill, "preflight", return_value={"image": "image"}), \
                 patch.object(drill, "rehearse") as run, patch("os.geteuid", return_value=1001), \
                 patch("os.umask"), patch("socket.if_nameindex", return_value=[(1, "lo"), (2, "eth0")]), \
                 patch("sys.stdout", new_callable=io.StringIO) as stdout:
                self.assertEqual(drill.main(), 1)
                self.assertIn("only loopback", json.loads(stdout.getvalue())["error"])
                run.assert_not_called()


@unittest.skipUnless(os.environ.get("DOCUMENT_RECOVERY_FIXTURE") == "1", "requires local recovery binaries")
class BackupIntegration(unittest.TestCase):
    """Use real PostgreSQL, age, physical archive extraction and document CLI on invented data."""

    def make_postgres(self, root, env, point):
        source = root / "pg-source"
        local = dict(env, PGHOST=str(root), PGUSER="recovery", PGDATABASE="postgres")
        drill.command(["initdb", "--no-locale", "-E", "UTF8", "--auth-local=trust", "--auth-host=reject",
                       "-U", "recovery", "-D", source], local, root)
        with drill.process(["postgres", "-D", source, "-h", "", "-k", root], local, root,
                           lambda: subprocess.run(["pg_isready", "-q"], env=local).returncode == 0):
            sql = (SCRIPT.parents[1] / "api-server/src/cold_tier/document_publications_expand.sql").read_text()
            fixture = f"""
                CREATE TABLE organization_projection_watermark
                    (organization_id NUMERIC, applied_sequence NUMERIC, commit_id TEXT, commit_checksum TEXT);
                CREATE TABLE organization_commit (organization_id NUMERIC, id TEXT, sequence NUMERIC, checksum TEXT);
                CREATE TABLE organization_commit_cursor (organization_id NUMERIC, next_sequence NUMERIC);
                INSERT INTO organization_projection_watermark VALUES (7,140,'7:140','{point["commitChecksum"]}');
                INSERT INTO organization_commit VALUES (7,'7:140',140,'{point["commitChecksum"]}');
                INSERT INTO organization_commit_cursor VALUES (7,141);
                CREATE SCHEMA lumiere_platform;
                {sql}
                INSERT INTO lumiere_platform.document_publication
                    (organization_id, company_id, document_id, version_id, checksum, author, reason,
                     decision, reviewer, decided_at, withdrawn_by, withdrawn_at)
                VALUES (7,3,21,32,'{point["published"]["sha256"]}',repeat('a',64),'ok',
                        'published',repeat('b',64),now(),NULL,NULL),
                       (7,3,21,31,'{point["withdrawn"]["sha256"]}',repeat('a',64),'ok',
                        'published',repeat('b',64),now(),repeat('a',64),now());
            """
            drill.command(["psql", "-X", "-v", "ON_ERROR_STOP=1", "-c", fixture], local, root)
            drill.command(["pg_dump", "-Fc", "-f", root / "postgres.dump"], local, root)
        point["postgresSha256"] = drill.digest(root / "postgres.dump")

    def make_physical(self, root, env, point):
        key = root / "age.key"
        drill.command(["age-keygen", "-o", key], env)
        recipient = drill.command(["age-keygen", "-y", key], env).decode().strip()
        with tarfile.open(root / "data.tar.gz", "w:gz") as archive:
            for name in ("metadata.toml", "replicas/sample", "auth/id_ecdsa"):
                entry = tarfile.TarInfo(name)
                entry.size = 4
                archive.addfile(entry, io.BytesIO(b"test"))
        encrypted = root / "data.tar.gz.age"
        drill.command(["age", "-r", recipient, "-o", encrypted, root / "data.tar.gz"], env)
        manifest = root / "manifest.json"
        manifest.write_text(json.dumps({
            "format": "lumiere-spacetimedb-physical-v1", "backup_id": "fixture",
            "image": "fixture/server@sha256:" + "1" * 64, "module_revision": "a" * 40,
            "object_key": "physical/fixture/data.tar.gz.age", "captured_at": "2026-12-14T12:00:00Z",
            "size_bytes": encrypted.stat().st_size, "sha256": drill.digest(encrypted),
        }))
        point["stdbManifestSha256"] = drill.digest(manifest)

    def make_documents(self, root, env, point):
        source = root / "source"
        refs = []
        for name in ("published", "withdrawn"):
            sample = point[name]
            key = "org-7/" + sample["object"]
            obj = source / key
            obj.parent.mkdir(exist_ok=True, parents=True)
            obj.with_suffix(".bin").write_bytes(name.encode())
            obj.with_suffix(".meta.json").write_text(json.dumps({
                "organizationId": 7, "objectKey": key, "completed": True,
                "actualSize": len(name), "createdBy": "fixture", "actualChecksum": sample["sha256"],
            }))
            refs.append({"kind": "document_version", "recordId": str(sample["versionId"]),
                         "key": key + ".bin", "sha256": sample["sha256"]})
        (root / "references.json").write_text(json.dumps(refs))
        (root / "documents").mkdir()
        capture = json.loads(drill.command(["document-blob-migrate", "backup", source,
                                            root / "references.json", "fixture", "--writers-fenced",
                                            "--local-backup", root / "documents"], env))
        point["snapshotSha256"] = capture["snapshotSha256"]
        source.rename(root / "disconnected")

    def test_recover_one_point(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            env = {"PATH": os.environ["PATH"], "LC_ALL": "C"}
            point = plan()
            self.make_postgres(root, env, point)
            self.make_physical(root, env, point)
            self.make_documents(root, env, point)
            manifest = root / "plan.json"
            manifest.write_text(json.dumps(point))
            args = [sys.executable, SCRIPT, root, drill.digest(manifest), "--dry-run"]
            preflight = json.loads(drill.command(args, env))
            self.assertEqual(preflight["status"], "preflight-only")
            self.assertEqual(preflight["documents"]["verifiedObjects"], 4)
            self.assertNotIn("age.key", str(preflight))
            self.assertNotIn(point["withdrawn"]["object"], str(preflight))
            self.assertEqual(drill.documents(root, point, env, root / "recovered"), preflight["documents"])
            work = root / "scratch"
            work.mkdir()
            with drill.restored_postgres(root, work, env) as pg:
                drill.check_postgres(point, pg)
                pg("UPDATE organization_commit_cursor SET next_sequence=142 WHERE organization_id=7")
                with self.assertRaisesRegex(drill.DrillError, "watermark mismatch"):
                    drill.check_postgres(point, pg)
            drill.command([sys.executable, drill.STDB_RESTORE, root / "manifest.json",
                           root / "data.tar.gz.age", root / "age.key", work / "stdb"],
                          dict(env, STDB_RECOVERY_ISOLATED="1", STDB_RECOVERY_IMAGE=preflight["image"]))
            self.assertFalse((work / "stdb/auth").exists())
            self.assertEqual((work / "stdb/replicas/sample").read_bytes(), b"test")
            for path in (manifest, root / "postgres.dump", root / "data.tar.gz.age",
                         root / "documents/fixture/objects/org-7" / (point["withdrawn"]["object"] + ".bin")):
                with self.subTest(path=path):
                    original = path.read_bytes()
                    path.write_bytes(original + b"bad")
                    result = subprocess.run(args, capture_output=True, env=env)
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(json.loads(result.stdout)["status"], "failed")
                    path.write_bytes(original)


if __name__ == "__main__":
    unittest.main()
