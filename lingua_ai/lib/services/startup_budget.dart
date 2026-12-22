import 'dart:async';

/// Default wait for network-bound startup checks before the first frame.
const startupNetworkBudget = Duration(milliseconds: 1500);

/// Waits for [work] for at most [budget]. The work keeps running afterwards
/// (it is never cancelled), and its errors are contained so a slow or failed
/// network check can never block or crash startup. Returns true when [work]
/// finished within the budget.
Future<bool> waitWithinBudget(Future<void> work, Duration budget) {
  final done = work.then<bool>((_) => true, onError: (Object _) => true);
  return Future.any([done, Future<bool>.delayed(budget, () => false)]);
}
