// Everything a command's result may depend on that this machine can show, as one digest: two equal ones mean that nothing
// changed in between. What it can't show (a database, the network, the time) is for the repository to rule out.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";

const TAKES_S = 60;

/**
 * Arguments: what else counts, then the ignored folders the command writes. It prints two digests. The first is of what
 * counts: the content of every file git tracks or would add, the stamps (inode, size, times) of every ignored one and of
 * what links lead to outside, the commit, branch and index, the environment, and the programs. The second is of all files'
 * stamps, which also show a change that was undone. No content of an ignored file is read, and no value is printed.
 */
const SCRIPT = String.raw`
use strict; use warnings;
use Cwd qw(getcwd realpath); use Digest::SHA; use POSIX (); use Time::HiRes qw(lstat);
my ($seed, @writes) = @ARGV;
none('CDPATH is set') if length($ENV{CDPATH} // '');
sub none { print STDERR "$_[0]\n"; exit 3 }
sub run { open(my $out, '-|', @_) or none("$_[0] did not start"); local $/; my $said = <$out>; close $out or none("$_[0] failed"); $said // '' }
my $here = getcwd();
chomp(my $top = run(qw(git rev-parse --show-toplevel)));
chdir $top or none("$top can't be opened");
my ($key, $still) = (Digest::SHA->new(256), Digest::SHA->new(256));
sub add { my $to = shift; $to->add(map { length($_) . ':' . $_ } @_) }
add($key, $seed, $here, join(' ', POSIX::uname()));
my $index = run(qw(git ls-files -s -z));
none('it has a git submodule') if $index =~ /(?:^|\0)160000 /;
add($key, $index, run(qw(git rev-parse HEAD)), run(qw(git rev-parse --abbrev-ref HEAD)), run(qw(git for-each-ref refs/tags)), join("\n", grep { !/^(?:branch|remote)\./ } split /\n/, run(qw(git config --list))));
my (%plain, %holds);
for my $path (split /\0/, run(qw(git ls-files -z -c -o --exclude-standard))) {
	none("another repository is inside: $path") if $path =~ m{/$};
	$plain{$path} = 1;
	$holds{$path} = 1 while $path =~ s{/[^/]*$}{};
}
my ($count, %seen) = (0);
sub stamp { join ' ', @{$_[0]}[0, 1, 2, 7, 9, 10] }
sub outside {
	my $path = shift;
	return if $seen{$path}++;
	my @is = lstat $path or none("$path can't be read");
	add($_, $path, stamp(\@is)) for $key, $still;
	walk($path, 0) if -d _;
}
sub walk {
	my ($folder, $own, $written) = @_;
	opendir(my $open, $folder) or none("$folder can't be read");
	my @names = sort grep { $_ ne '.' && $_ ne '..' } readdir $open;
	closedir $open;
	for my $name (@names) {
		my $path = $folder eq '.' ? $name : "$folder/$name";
		next if $path eq '.git';
		none('it has more than 500,000 files') if ++$count > 500_000;
		my $plain = $own && $plain{$path};
		my $output = $written || grep { $path eq $_ } @writes;
		next if $own && $output && !$plain && !$holds{$path};
		my @is = lstat $path or none("$path went away");
		if (-l _) {
			my $to = readlink($path) // '';
			add($_, 'link', $path, $to) for $key, $still;
			my $real = realpath($path);
			outside($real) if defined $real && -e $real && index("$real/", "$top/") != 0;
		} elsif (-d _) {
			add($key, 'folder', $path);
			walk($path, $own, $output);
		} else {
			add($still, $path, stamp(\@is));
			add($key, $path, stamp(\@is)) if !$plain;
			next if !$plain;
			none("$path is no file") if !-f _;
			my $text = Digest::SHA->new(256);
			eval { $text->addfile($path, 'b'); 1 } or none("$path can't be read");
			add($key, 'file', $path, $is[2] & 0111 ? 'x' : '', $text->hexdigest);
		}
	}
}
sub led {
	my $path = shift;
	return if !-e $path;
	outside($path);
	my $real = realpath($path);
	outside($real) if defined $real;
}
walk('.', 1);
# Tools also read these above the repository, and in the person's own folder.
my $above = qr/^(?:node_modules|package\.json|pnpm-workspace\.yaml|\.npmrc|\.yarnrc.*|tsconfig.*\.json|\.babelrc.*|babel\.config\..*|rust-toolchain.*|go\.work.*|\.tool-versions|\.nvmrc|\.node-version|\.python-version)$/;
for (my $up = $top; $up =~ s{/[^/]*$}{};) {
	for ([$up, $above], ["$up/.cargo", qr/^config/]) {
		my ($folder, $name) = @$_;
		opendir(my $open, "$folder/") or next;
		led("$folder/$_") for sort grep { $_ =~ $name } readdir $open;
	}
}
my $home = $ENV{HOME} // '';
for my $path ("$home/.npmrc", map { ("$_/config", "$_/config.toml") } $ENV{CARGO_HOME} // "$home/.cargo") {
	led($path);
}
for my $name (sort keys %ENV) {
	add($key, 'variable', $name, $ENV{$name}) if $name !~ /^(?:_|PWD|OLDPWD|SHLVL)$/;
}
for my $name (qw(sh bash git make cc node npm npx pnpm yarn bun deno cargo rustc go python3 ruby java php)) {
	for my $folder (split /:/, $ENV{PATH} // '') {
		next if !-x "$folder/$name" || -d _;
		my $real = realpath("$folder/$name") // none("$folder/$name can't be read");
		my @is = lstat $real;
		add($key, 'program', $name, $real, stamp(\@is));
		last;
	}
}
my %versions = ('package.json' => [[qw(node --version)]], 'Cargo.toml' => [[qw(rustc -vV)], [qw(cargo -V)]], 'go.mod' => [[qw(go version)], [qw(go env GOFLAGS GOOS GOARCH CGO_ENABLED GOEXPERIMENT GOWORK GOTOOLCHAIN)]], 'pyproject.toml' => [[qw(python3 -VV)]]);
chdir $here or none("$here can't be opened");
for my $file (sort keys %versions) {
	add($key, run(@$_)) for -e $file || -e "$top/$file" ? @{$versions{$file}} : ();
}
print $key->hexdigest, ' ', $still->hexdigest, "\n";
`;

export type Print = { readonly key: string; readonly still: string } | { readonly why: string };

/** The digests of `folder`'s repository for `seed`, or why there are none. `writes`: ignored folders to leave out. */
export async function fingerprint(
	env: ExecutionEnv,
	folder: string,
	seed: string,
	writes: readonly string[],
	context: Context,
): Promise<Print> {
	const said = { stdout: "", stderr: "" };
	const at = await env.absolutePath(folder, context);
	if (!at.ok) return { why: at.error.message };
	const ran = await env.exec(
		["perl", "-e", SCRIPT, "--", seed, ...writes],
		{
			cwd: at.value,
			timeout: TAKES_S,
			onOutput: (text, _, { stream }) => {
				said[stream] += text;
			},
		},
		context,
	);
	context.abortSignal?.throwIfAborted();
	if (!ran.ok) return { why: ran.error.message };
	const [, key, still] = /^(\w{64}) (\w{64})\n$/.exec(said.stdout) ?? [];
	if (ran.value.exitCode === 0 && key !== undefined && still !== undefined) return { key, still };
	return { why: said.stderr.trim().slice(-300) || `exit code ${ran.value.exitCode}` };
}

/** Whether nothing changed between two of them, nor was changed and put back. */
export const same = (one: Print, other: Print) =>
	"key" in one && "key" in other && one.key === other.key && one.still === other.still;
