"""Run an approved synchronous Customer activation under SEO locks."""

from pathlib import Path
import argparse
import subprocess
import sys

from customer_deployment_guard import deployment_guard


def main():
    parser = argparse.ArgumentParser(description=__doc__)

    parser.add_argument("--live", required=True, type=Path)
    parser.add_argument("--refresh-lock", type=Path)
    parser.add_argument("--publisher-lock", type=Path)
    parser.add_argument("--recovery-root", type=Path)

    parser.add_argument(
        "--execute",
        action="store_true",
        help="Explicitly authorize the supplied command"
    )

    parser.add_argument(
        "command",
        nargs=argparse.REMAINDER
    )

    args = parser.parse_args()

    command = args.command

    if command and command[0] == "--":
        command = command[1:]

    if not args.execute:
        parser.error("--execute is required")

    if not command:
        parser.error("Activation command is required")

    try:
        with deployment_guard(
            live=args.live,
            refresh_lock=args.refresh_lock,
            publisher_lock=args.publisher_lock,
            recovery_root=args.recovery_root
        ) as lock_fds:
            print(
                "Customer deployment locks acquired.",
                flush=True
            )

            # The activation command must run synchronously
            # and complete its own rollback before exiting.
            result = subprocess.run(
                command,
                shell=False,
                check=False,
                pass_fds=lock_fds
            )

            print(
                "Activation exit code:",
                result.returncode,
                flush=True
            )

            if result.returncode < 0:
                return 128 + abs(result.returncode)

            return result.returncode

    except Exception as error:
        print(
            f"Guarded activation blocked: {error}",
            file=sys.stderr
        )

        return 1


if __name__ == "__main__":
    sys.exit(main())
