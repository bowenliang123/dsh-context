import { Component, type ReactNode } from 'react'

interface QuietBoundaryState {
  readonly failed: boolean
}

export class QuietBoundary extends Component<{ readonly children?: ReactNode }, QuietBoundaryState> {
  state: QuietBoundaryState = { failed: false }

  static getDerivedStateFromError(): QuietBoundaryState {
    return { failed: true }
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}
